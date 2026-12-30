'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {tmpdir} = require('node:os');
const {spawnSync} = require('node:child_process');
const {Client} = require('@modelcontextprotocol/sdk/client/index.js');
const {StdioClientTransport} = require('@modelcontextprotocol/sdk/client/stdio.js');
const {demo} = require('../demo.cjs');
const {snapshot} = require('../tools/board/server.cjs');
const {schema,record} = require('../task.cjs');
const {folder} = require('../tools/board/records.cjs');

test('a failed check submitted for review is progress, not a confirmation',()=>{
  const task = record({project:'demo',id:'T1',stage:'verify',note:'Check failed'},1);
  assert.equal(task.done,0);
  assert.equal(task.events[0].kind,'~');
});

test('single-line fields reject embedded line and paragraph separators',()=>{
  const input = {project:'demo',id:'T1',agent:'A',title:'Example',stage:'build',note:'Progress'};
  for (const field of ['agent','title','note','evidence']) {
    for (const sep of ['\n','\r','\u2028','\u2029']) {
      assert.equal(schema.safeParse({...input,[field]:`a${sep}b`}).success,false);
    }
  }
});

test('the optional importer reads only the selected task home',t=>{
  const home = fs.mkdtempSync(path.join(tmpdir(),'ledger-'));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const override = path.join(home,'override');
  for (const [name,base] of [['default',path.join(home,'.local/share/opencode/tasks')],['alternate',override]]) {
    const repo = path.join(home,name);
    const dir = path.join(base,folder(repo));
    fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(path.join(dir,'task.md'),`# T1 · Example\nAgent: dev · Status: planned\nRepo root: ${repo}\n## Log\n`);
  }
  const probe = `const {projects}=require('./tools/board/records.cjs');
    console.log(JSON.stringify(projects().filter(p=>p.tasks.length).map(p=>p.summary.name)))`;
  for (const [env,names] of [[{},['default']],[{OC_TASK_HOME:override},['alternate']],[{OC_TASK_HOME:path.join(home,'missing')},[]]]) {
    const result = spawnSync(process.execPath,['-e',probe],{env:{HOME:home,USERPROFILE:home,...env}});
    assert.equal(result.status,0);
    assert.deepEqual(JSON.parse(result.stdout),names);
  }
});

test('CLI and MCP share a ticket; the demo never reads it',async t=>{
  const dir = fs.mkdtempSync(path.join(tmpdir(),'board-test-'));
  const env = {FACTORY_BOARD_HOME:dir,FACTORY_BOARD_OPENCODE:'0'};
  Object.assign(process.env,env);
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const input = {project:'sample',id:'QA-1',title:'Example',agent:'CLI',stage:'intent',note:'Define the test'};
  const cli = spawnSync(process.execPath,['task.cjs'],{input:JSON.stringify(input),env});
  assert.equal(cli.status,0);
  const initial = await snapshot('all');
  assert.equal(initial.tasks[0].lane,'planned');
  const client = new Client({name:'board-test',version:'1.0.0'});
  await client.connect(new StdioClientTransport({command:process.execPath,args:[path.resolve('mcp.cjs')],env}));
  t.after(()=>client.close());
  assert.deepEqual((await client.listTools()).tools.map(x=>x.name),['report_task']);
  const send = fields=>client.callTool({name:'report_task',arguments:{...input,agent:'MCP',...fields}});
  for (const [stage,lane] of [['signal','blocked'],['build','running'],['verify','review'],['merge','done']]) {
    assert.ok(!(await send({stage,evidence:'Synthetic check'})).isError);
    const result = await snapshot('all');
    assert.equal(result.tasks.length,1);
    assert.equal(result.tasks[0].key,initial.tasks[0].key);
    assert.equal(result.tasks[0].lane,lane);
    assert.equal(result.tasks[0].agent,'MCP');
    assert.equal(result.usage,null);
    assert.doesNotMatch(JSON.stringify(result),/board-test-/);
  }
  assert.ok((await send({stage:'merge'})).isError);
  assert.ok((await send({project:'../other'})).isError);
  assert.equal((await send({project:'second'})).isError,undefined);
  const both = await snapshot('all');
  assert.equal(both.tasks.length,2);
  for (const {id,name} of both.projects) {
    assert.equal((await snapshot(id)).tasks[0].projectSlug,name);
    assert.equal(both.tasks.find(t=>t.projectId===id).projectSlug,name);
  }
  const preview = demo();
  assert.equal(preview('all').tasks.length,15);
  assert.equal(preview(initial.projects[0].id),null);
  assert.doesNotMatch(JSON.stringify(preview('all')),/QA-1|sample/);
});
