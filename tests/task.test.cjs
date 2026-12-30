'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {parseTask} = require('../tools/board/task.cjs');

function source(status, log) {
  return `# FG1 · Add widget
Agent: dev · Status: ${status} · Session: ses_current · tries: 0
Repo root: /private/work/widget
## Brief
Files (only these): \`/private/work/widget/a.js\`, \`b.js\`
## Edits
E1. Add widget
## Steps
S1. Verify
## Log
## Attempt 1
Revision: old
- [x] S1 old
## Report
STATUS: done
## Attempt 2
Revision: abc
${log}`;
}

function fixture(status, log = '', age = 0) {
  return parseTask(source(status, log), 100, 100 + age);
}

const done = `## Report
STATUS: done
Revision: abc
Attempt: 2`;
const complete = `- [x] S1 ok\n- [x] E1 ok\n${done}`;

test('a new seal retires earlier confirmations, reports and screenshot identities',()=>{
  const old = source('done',complete+'\nEvidence: old proof')
    .replace('## Attempt 2','<!-- oc-task revision: abc -->\n## Attempt 2');
  const parse = text=>parseTask(text,100,100);
  assert.equal(parse(old).lane,'done');
  assert.equal(parse(old+'\n```\n<!-- oc-task revision: def -->\n```').lane,'done');
  const revised = old+'\n<!-- oc-task revision: def -->';
  const task = parse(revised);
  assert.equal(task.lane,'blocked');
  assert.equal(task.attempt,'');
  assert.equal(task.done,0);
  assert.deepEqual(task.events,[]);
  assert.deepEqual(task.brief,{});
  const next = revised+'\n## Attempt 3\nRevision: def\n'+complete.replace('Attempt: 2','Attempt: 3').replace('abc','def');
  assert.equal(parse(next).lane,'done');
  assert.equal(parse(next.replaceAll('Revision: def','Revision: abc')).lane,'blocked');
});

test('failed and stopped attempts require attention even with a complete report',()=>{
  for (const status of ['failed','stopped']) for (const log of ['',complete]) {
    const task = fixture(status,log);
    assert.equal(task.lane,'blocked');
    assert.match(task.issue,new RegExp(status,'i'));
  }
});

test('ignores non-tasks, older attempts, examples and repeated completions', () => {
  assert.equal(parseTask('# Index\n## Log', 42), null);
  assert.deepEqual(fixture('running', `
- [>] next: check /private/work/widget/a.js for ses_current
- [x] E1 complete
- [x] E1 reconfirmed
<!--
- [x] S1 example
-->
\`\`\`text
## Attempt 3
${done}
\`\`\``), {
    id: 'FG1', title: 'Add widget', agent: 'dev', status: 'running', report: '',
    lane: 'running', issue: '', step: 'S1. Verify', files: ['a.js', 'b.js'],
    events: [
      {kind: '>', text: 'next: check a.js for [session]'},
      {kind: 'x', text: 'E1 complete'},
      {kind: 'x', text: 'E1 reconfirmed'},
    ],
    updated: 100, done: 1, total: 2, attempt:'2-abc', brief:{}, goal:'', why:'',
  });
});

test('completion brief uses only the latest matching report and strips task identifiers', () => {
  const report = complete + '\nResult: Fixed\nVerify: passed\nEvidence: /private/work/widget/test.cjs ses_current\nLeft: none';
  assert.deepEqual(fixture('done',report).brief,{Result:'Fixed',Verify:'passed',Evidence:'test.cjs [session]'});
  assert.deepEqual(fixture('done',report.replace('Attempt: 2','Attempt: 3')).brief,{});
  assert.deepEqual(fixture('running',report+'\n## Attempt 3\nRevision: xyz').brief,{});
});

test('running becomes stale strictly after one hour, unlike planned work', () => {
  assert.equal(fixture('planned', '', 3600001).lane, 'planned');
  assert.equal(fixture('running', '', 3600000).lane, 'running');
  const stale = fixture('running', '', 3600001);
  assert.equal(stale.lane, 'blocked');
  assert.match(stale.issue, /60/);
});

test('latest report awaits closure even after an hour; only accepted done closes', () => {
  const reported = fixture('running', `## Report\nSTATUS: question\n${complete}`, 7200000);
  assert.equal(reported.lane, 'review');
  assert.equal(reported.issue, '');
  const accepted = fixture('done', complete);
  assert.equal(accepted.lane, 'done');
  assert.equal(accepted.step, '');
  assert.equal(accepted.done, 2);
  assert.equal(accepted.issue, '');
});

test('missing and unfinished reports surface a reason', () => {
  for (const [status, log] of [
    ['done', ''], ['done', `${done}\n## Report\nSTATUS: partial`],
    ['running', '## Report\nSTATUS: partial'],
    ['running', '## Report\nSTATUS: question'],
    ['running', '## Report\nSTATUS: blocked'],
    ['blocked', ''],
  ]) {
    const result = fixture(status, log);
    assert.equal(result.lane, 'blocked', log);
    assert.ok(result.issue, log);
  }
});

test('done requires both report identities and the current attempt revision', () => {
  for (const status of ['running', 'done']) {
    for (const text of [
      source(status, complete.replace('Attempt: 2', '')),
      source(status, complete.replace('Revision: abc', '')),
      source(status, complete).replace('Revision: abc', ''),
      source(status, complete.replace('Attempt: 2', 'Attempt: 1')),
      source(status, complete.replace('abc', 'old')),
    ]) {
      const result = parseTask(text, 100, 100);
      assert.equal(result.lane, 'blocked');
      assert.match(result.issue, /attempt|revision/i);
    }
  }
});

test('review and closure require every declared item in this attempt', () => {
  for (const status of ['running', 'done']) {
    for (const item of ['S1', 'E1']) {
      const result = fixture(status, complete.replace(`[x] ${item}`, `[~] ${item}`));
      assert.equal(result.lane, 'blocked');
      assert.match(result.issue, /confirmation/i);
      assert.equal(result.done, 1);
    }
  }
  const empty = source('done', done).replace('S1. Verify', 'none').replace('E1. Add widget', 'none');
  assert.equal(parseTask(empty, 100, 100).lane, 'done');
});

test('redacts session tokens without damaging filenames, identifiers or dashes', () => {
  const text = source('running', '- [x] S1 cases_passed cases_current.js a-b ses_current (ses_other)');
  for (const session of ['ses_current', '-']) {
    const result = parseTask(text.replace('ses_current', session), 100, 100);
    assert.equal(result.events[0].text, 'S1 cases_passed cases_current.js a-b [session] ([session])');
  }
});

test('only a full pass verdict clears reviewer work', () => {
  for (const [verdict, reason] of [
    ['pass', null], ['fix needed', /requested fixes/i], ['not assessed', /not assessed/i],
    ['fixed', /unknown/i], ['pass later', /unknown/i], ['', /missing/i],
  ]) {
    const text = source('done', complete + (verdict ? `\nVERDICT: ${verdict}` : ''));
    const result = parseTask(text.replace('Agent: dev', 'Agent: reviewer'), 100, 100);
    assert.equal(result.lane, reason ? 'blocked' : 'done', verdict);
    if (reason) assert.match(result.issue, reason);
  }
});
