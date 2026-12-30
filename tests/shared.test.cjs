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
  assert.equal((await snapshot('all')).tasks.length,2);
  const preview = demo();
  assert.equal(preview('all').tasks.length,15);
  assert.equal(preview(initial.projects[0].id),null);
  assert.doesNotMatch(JSON.stringify(preview('all')),/QA-1|sample/);
});
