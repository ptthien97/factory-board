'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {runInNewContext} = require('node:vm');
const {board, allProjects, projectWindow} = require('../tools/board/server.cjs');
const {rank} = require('../tools/board/records.cjs');
const {usage, totals} = require('../tools/board/usage.cjs');

test('model costs separate project totals from completed calls and omit inherited history', t=>{
  const db = new (require('node:sqlite').DatabaseSync)(':memory:');
  t.after(()=>db.close());
  db.exec(`
    CREATE TABLE session_v2(id, directory, cost, tokens_input, tokens_output, time_updated, time_created, fork_session_id);
    CREATE TABLE session_message(id INTEGER PRIMARY KEY, session_id, type, time_created, time_updated, data);
    INSERT INTO session_v2 VALUES ('parent','/demo',1,0,0,10,1,NULL),
      ('fork','/demo',0.5,0,0,20,12,'parent'), ('other','/demo/else',100,0,0,3,1,NULL);
  `);
  const insert = db.prepare('INSERT INTO session_message(session_id,type,time_created,time_updated,data) VALUES(?,?,?,?,?)');
  const call = (id,time,cost,extra={},type='assistant')=>insert.run(id,type,time,time,JSON.stringify({
    model:{id:'mock',providerID:'fixture'},time:{completed:time},cost,content:'private prompt',credentialID:'private key',...extra
  }));
  call('other',22,100);
  call('parent',2,0.75);
  call('fork',2,0.75);
  call('fork',13,0.5,{status:'completed',time:{}},'compaction');
  call('fork',14,undefined);
  call('fork',15,0);
  call('fork',16,5,{error:{message:'failed'}});
  call('fork',17,7,{time:{}});
  call('fork',18,10,{},'user');
  const memo = new Map();
  assert.deepEqual(totals(db,['/demo','/missing']),{total:1.5,projects:1,sessions:2});
  assert.equal(totals(db,['/missing']),null);
  const result = usage(db,'/demo',memo);
  assert.equal(result.total,1.5);
  assert.equal(result.calls,4);
  assert.deepEqual(result.recent.map(r=>r.cost),[0,null,0.5,0.75]);
  assert.deepEqual(result.models,[{model:'mock',provider:'fixture',calls:4,priced:3,cost:1.25}]);
  assert.doesNotMatch(JSON.stringify(result),/private|parent|fork/);
  assert.equal(usage(db,'/missing',memo),null);
  call('fork',21,0.00012);
  db.exec("UPDATE session_v2 SET cost=0.50012 WHERE id='fork'");
  assert.equal(usage(db,'/demo',memo).recent[0].cost,0.00012);
});

test('14-day project window and 7-day archive use strict boundaries and preserve open records',()=>{
  const day = 86400000, now = 50*day;
  const row = (id,days,lane='done')=>({
    summary:{id,updated:now-days*day,count:1},
    tasks:[{lane,updated:now-days*day}]
  });
  const rows = [row('week',7),row('edge',14,'review'),row('old',15),row('open',16,'blocked'),row('mixed',1),row('closed',9)];
  rows[4].tasks.push({lane:'done',updated:now-7*day-1});
  const live = projectWindow(rows,false,now);
  assert.deepEqual(live.map(p=>p.summary.id),['week','edge','mixed']);
  assert.equal(live[2].summary.count,1);
  assert.deepEqual(projectWindow(rows,true,now).map(p=>p.summary.id),['old','mixed','closed']);
  assert.equal(rows[4].tasks.length,2);
});

test('global board isolates repeated filenames, project labels and evidence', () => {
  const task = {key:'0123456789abcdef',id:'QA',updated:10,attempt:'1-first'};
  const rows = ['aaaaaaaaaaaa','bbbbbbbbbbbb'].map((id,i)=>({
    summary:{id,name:'demo',count:1},owner:`/private/${i}/demo`,tasks:[{...task,updated:10+i}]
  }));
  const result = allProjects(rows,null);
  assert.equal(result.project,'all');
  assert.deepEqual(result.changes,[]);
  assert.deepEqual(result.tasks.map(t=>t.updated),[11,10]);
  assert.equal(new Set(result.tasks.map(t=>t.key)).size,2);
  assert.deepEqual(result.tasks.map(t=>t.projectName),['demo · bbbbb','demo · aaaaa']);
  assert.equal(rows[0].tasks[0].key,task.key);
  assert.doesNotMatch(JSON.stringify(result),/\/private\//);
});

test('Jev state order keeps work needing a human ahead of ongoing work',()=>{
  const tasks = ['done','running','planned','review','blocked'].map(lane=>({lane}));
  tasks.push({lane:'blocked',issue:'Awaiting answer'});
  for (const expected of ['question','blocked','review','planned','running','done']) {
    assert.equal(rank(tasks),expected);
    tasks.pop();
  }
});


test('board exposes only the intended pages and same-origin reads',async t => {
  const server = board(() => ({tasks:[],changes:[]}));
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}`;
  const headers = {'X-Factory-Board':'1'};
  assert.equal((await fetch(url + '/state')).status,403);
  assert.equal((await fetch(url + '/state',{headers:{...headers,origin:'https://example.org'}})).status,403);
  assert.equal((await fetch(url + '/state',{method:'POST',headers})).status,405);
  assert.equal((await fetch(url + '/server.cjs')).status,404);
  assert.deepEqual(await (await fetch(url + '/state',{headers})).json(),{tasks:[],changes:[]});
});

test('Desktop panel follows the current session, distinguishes idle from accepted, opens the board', () => {
  let panel, command, opened, slot;
  const parent = {id:'a',directory:'/local/sample-app',busy:true,serverId:'local'};
  const children = [
    {id:'b',parentId:'a',title:'Wait',status:'waiting-question'},
    {id:'c',parentId:'a',title:'Finished',busy:false},
    {id:'d',parentId:'z',title:'Unrelated'},
  ];
  const sessions = {Get:()=>parent,Routed:()=>parent,List:()=>children};
  const contracts = {Use:()=>({Get:()=>({canOpen:()=>true,open:(id,url)=>{opened=[id,url]}})})};
  const ctx = {GetService:name=>({Sessions:sessions,Contracts:contracts})[name],
    AddSlot:s=>{slot=s},AddPanel:p=>{panel=p},AddCommand:c=>{command=c}};
  const ui = {text:t=>t,col:(_,children)=>children,button:b=>b.text};
  runInNewContext(readFileSync('tools/desktop-agents/init.js','utf8'),{
    module:{},require:name=>name==='@opencode/ui'?ui:{defineWindow:setup=>setup(ctx)}
  });
  const content = JSON.stringify(panel.render(null,{sessionId:'a'}));
  for (const label of ['Working · 1','Needs attention · 1','Idle · 1','Wait','Finished']) assert.ok(content.includes(label));
  assert.ok(!content.includes('Unrelated'));
  assert.equal(slot.at,'session.header');
  assert.match(slot.render(null,{sessionId:'a'}),/1 working/);
  assert.equal(slot.render(null,{sessionId:'a',compact:true}),'Agents 1/3');
  command.run();
  assert.deepEqual(opened,['a','http://127.0.0.1:4197/#all']);
  parent.directory='/local/another';
  assert.equal(command.enabled(),true);
  assert.match(JSON.stringify(panel.render(null,{sessionId:'a'})),/Signal → Intent → Build → Verify → Merge/);
  parent.serverId='remote';
  assert.equal(command.enabled(),false);
  assert.equal(panel.enabled('a'),false);
  assert.equal(slot.render(null,{sessionId:'a'}),null);
});
