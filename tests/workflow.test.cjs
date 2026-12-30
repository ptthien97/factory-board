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

test('Desktop header and panel share a local scope; only explicit board actions open all projects', () => {
  let panel, command, opened, slot, tab;
  const parent = {id:'a',directory:'/local/app',projectId:'p',busy:true,serverId:'local'};
  const rows = [
    parent,
    {id:'b',parentId:'a',title:'Wait',status:'waiting-question'},
    {id:'c',parentId:'a',title:'Finished',busy:false},
    {id:'d',title:'Sibling',status:'busy'},
    {id:'e',title:'Worktree',directory:'/other/app',status:'error'},
    {id:'f',title:'Other project',directory:'/second/app',projectId:'q'},
    {id:'g',title:'Remote',parentId:'a',serverId:'remote'},
  ].map(row=>({directory:parent.directory,projectId:'p',serverId:'local',...row}));
  const sessions = {Get:id=>rows.find(s=>s.id===id),Routed:()=>rows[0],
    List:({server,directory})=>{
      assert.equal(server,'local');
      return rows.filter(s=>!directory || s.directory===directory);
    }};
  const contracts = {Use:()=>({Get:()=>({canOpen:()=>true,open:(id,url)=>{opened=[id,url]}})})};
  const layout = {OpenPanel:(key,props)=>{tab=[key,props.sessionId]}};
  const ctx = {GetService:name=>({Sessions:sessions,Contracts:contracts,Layout:layout})[name],
    CreateSignal:()=>({Fire(){},Version:()=>0}),
    AddSlot:s=>{slot=s},AddPanel:p=>{panel=p},AddCommand:c=>{command=c}};
  const ui = {text:t=>t,col:(_,children)=>children,button:b=>b,segmented:s=>s};
  runInNewContext(readFileSync('tools/desktop-agents/init.js','utf8'),{
    module:{},require:name=>name==='@opencode/ui'?ui:{defineWindow:setup=>setup(ctx)}
  });
  const render = (sessionId='a')=>panel.render(null,{sessionId}).flat(Infinity);
  const picker = id=>render(id).find(n=>n.items);
  const header = compact=>slot.render(null,{sessionId:'a',compact});
  const content = JSON.stringify(render());
  for (const label of ['Working · 1','Needs attention · 1','Idle · 1','Wait','Finished']) assert.ok(content.includes(label));
  assert.doesNotMatch(content,/Sibling|Worktree|Other project|Remote/);
  assert.equal(slot.at,'session.header');
  assert.match(header().text,/Session.*1 working/);
  assert.match(header(true).text,/Session.*1\/3/);
  header().onPress();
  assert.deepEqual(tab,['agents','a']);
  assert.equal(opened,undefined);
  assert.equal(picker().value,'session');
  picker().onChange({value:'folder'});
  assert.match(JSON.stringify(render()),/Sibling/);
  assert.doesNotMatch(JSON.stringify(render()),/Worktree|Other project|Remote/);
  assert.match(header(true).text,/Folder.*2\/4/);
  picker().onChange({value:'project'});
  assert.match(JSON.stringify(render()),/Worktree/);
  assert.doesNotMatch(JSON.stringify(render()),/Other project|Remote/);
  assert.match(header().text,/Project.*2 working.*2 need attention/);
  assert.equal(picker('d').value,'session');
  render().find(n=>n.text==='Task board · All projects').onPress();
  assert.deepEqual(opened,['a','http://127.0.0.1:4197/#all']);
  opened=undefined;
  command.run();
  assert.deepEqual(opened,['a','http://127.0.0.1:4197/#all']);
  panel.onClose({sessionId:'a'});
  assert.equal(picker().value,'session');
  for (let i=0;i<10;i++) rows.push({...rows[2],id:`idle${i}`,title:`Idle agent ${i}`});
  assert.ok(render().includes('Idle · 11'));
  assert.ok(!render().includes('Idle agent 9'));
  render().find(n=>n.text==='Show more idle (1 left)').onPress();
  assert.ok(render().includes('Idle agent 9'));
  picker().onChange({value:'project'});
  rows[0].directory='/local/another';
  assert.equal(command.enabled(),true);
  assert.equal(picker().value,'session');
  for (const missing of [null,'global']) {
    rows[0].projectId=missing;
    assert.ok(!picker().items.some(item=>item.id==='project'));
  }
  rows[0].serverId='remote';
  assert.equal(command.enabled(),false);
  assert.equal(panel.enabled('a'),false);
  assert.equal(slot.render(null,{sessionId:'a'}),null);
  assert.equal(panel.render(null,{sessionId:'a'}),null);
});
