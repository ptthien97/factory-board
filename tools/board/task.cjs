'use strict';

// Examples in the brief and the protocol's log template aren't task activity.
function visibleLines(text) {
  const lines = [];
  let seal;
  let fence = null;
  let comment = false;
  for (let line of text.split(/\r?\n/)) {
    if (fence) {
      if (fence.test(line)) fence = null;
      continue;
    }
    // A seal begins a new history segment, even before its first attempt.
    const revision = !comment && line.match(/^<!-- oc-task revision: ([0-9a-f]+) -->$/);
    if (revision) {
      seal = {revision:revision[1],offset:lines.length};
      continue;
    }
    if (comment) {
      const end = line.indexOf('-->');
      if (end < 0) continue;
      line = line.slice(end + 3);
      comment = false;
    }
    line = line.replace(/<!--.*?-->/g, '');
    const start = line.indexOf('<!--');
    if (start >= 0) {
      comment = true;
      line = line.slice(0, start);
    }
    const marker = line.match(/^\s*(`{3,}|~{3,})/);
    if (marker) {
      fence = new RegExp(`^\\s*${marker[1][0]}{${marker[1].length},}\\s*$`);
    } else if (line.trim()) {
      lines.push(line.trim());
    }
  }
  return {lines,seal};
}

function placement(status, report, conflict, stale) {
  if (status === 'failed' || status === 'stopped') return ['blocked',`Task ${status}`];
  if (conflict) return ['blocked', conflict];
  if (status === 'done' && report !== 'done') {
    return ['blocked', report ? `Closed with ${report} report` : 'Closed without a report'];
  }
  for (const state of [report, status]) {
    if (state === 'partial') return ['blocked', 'Partial work'];
    if (state === 'question') return ['blocked', 'Awaiting answer'];
    if (state === 'blocked') return ['blocked', 'Blocked'];
  }
  if (status === 'done') return ['done', ''];
  if (report === 'done') return ['review', ''];
  if (status === 'running') {
    return stale ? ['blocked', 'No update for over 60 minutes'] : ['running', ''];
  }
  return ['planned', ''];
}

function field(lines, prefix) {
  const matches = lines.filter(line => line.startsWith(prefix));
  return matches.length === 1 ? matches[0].slice(prefix.length).trim() : '';
}

function reportConflict(current, body, report, agent, missingItems) {
  const revision = field(current.slice(0, current.indexOf('## Report')), 'Revision:');
  const reportedRevision = field(body, 'Revision:');
  const attempt = field(body, 'Attempt:');
  if (report === 'done' && (!revision || !reportedRevision || !attempt)) {
    return 'Missing attempt or revision identity';
  }
  if ((attempt && `## Attempt ${attempt}` !== current[0])
      || (reportedRevision && reportedRevision !== revision)) {
    return 'Report does not match current attempt or revision';
  }
  if (report === 'done' && missingItems) return 'Missing step confirmations';
  if (report && !['done', 'partial', 'blocked', 'question'].includes(report)) {
    return 'Unknown report status';
  }
  const verdict = field(body, 'VERDICT:').toLowerCase();
  if (verdict === 'fix needed') return 'Reviewer requested fixes';
  if (verdict === 'not assessed') return 'Review not assessed';
  if (verdict && verdict !== 'pass') return 'Unknown reviewer verdict';
  if (agent === 'reviewer' && report === 'done' && !verdict) return 'Missing reviewer verdict';
  return '';
}

function parseTask(text, mtimeMs, nowMs = Date.now()) {
  const {lines,seal} = visibleLines(text);
  const heading = lines[0]?.match(/^# ([\w.-]+)\s+·\s+(.+)$/);
  const meta = lines[1]?.match(/^Agent:\s*([^·]+?)\s*·\s*Status:\s*([\w-]+)/);
  if (!heading || !meta) return null;

  const root = lines.find(line => line.startsWith('Repo root:'))?.slice(10).trim();
  const session = lines[1].match(/Session:\s*([^·]+)/)?.[1].trim();
  function clean(value) {
    if (root && root !== '/') value = value.replaceAll(`${root}/`, '').replaceAll(root, '[repo]');
    if (session && session !== 'none' && session !== '-') {
      value = value.replaceAll(session, (match, offset, text) =>
        /\w/.test(text[offset - 1] || '') || /\w/.test(text[offset + match.length] || '')
          ? match : '[session]');
    }
    return value.replace(/\bses_[\w-]+/g, '[session]').trim();
  }

  const log = lines.indexOf('## Log');
  const brief = lines.slice(0, log < 0 ? lines.length : log);
  const items = new Map();
  let section = '';
  for (const line of brief) {
    if (line.startsWith('## ')) section = line;
    if (section !== '## Steps' && section !== '## Edits') continue;
    const item = line.match(/^(?:[-*] |### )?([ES]\d+)\b[.:)]?\s*(.*)$/);
    if (item) items.set(item[1], clean(line));
  }
  const scope = brief.find(line => /^Files(?: \(only these\))?:/.test(line)) || '';
  const files = scope.slice(scope.indexOf(':') + 1).split(/[,;]/)
    .map(file => clean(file.replaceAll('`', ''))).filter(file => file && file !== 'none');

  const start = lines.findLastIndex(line => /^## Attempt \d+$/.test(line));
  const candidate = log < 0 || start <= log ? [] : lines.slice(start);
  const firstReport = candidate.indexOf('## Report');
  const revision = field(candidate.slice(1, firstReport < 0 ? undefined : firstReport), 'Revision:');
  const outdated = candidate.length && seal && seal.offset > log &&
    (start < seal.offset || revision !== seal.revision);
  const current = outdated ? [] : candidate;
  const completed = new Set();
  const events = [];
  for (const line of current) {
    const event = line.match(/^- \[([x~!?>])\]\s+(.+)$/);
    if (!event) continue;
    const [, kind, detail] = event;
    const key = detail.match(/^([ES]\d+)\b/)?.[1];
    if (kind === 'x' && items.has(key)) completed.add(key);
    events.push({kind, text: clean(detail)});
  }
  const step = [...items].find(([key]) => !completed.has(key))?.[1] || '';
  const lastReport = current.lastIndexOf('## Report');
  const body = lastReport < 0 ? [] : current.slice(lastReport + 1);
  const report = body.find(line => line.startsWith('STATUS:'))?.slice(7).trim().toLowerCase() || '';
  const status = meta[2].toLowerCase();
  const conflict = outdated ? 'Waiting for an attempt on the latest revision'
    : reportConflict(current, body, report, meta[1], completed.size < items.size);
  const [lane, issue] = placement(status, report, conflict, nowMs - mtimeMs > 3600000);
  const attempt = current[0]?.slice(11);
  const briefFields = {};
  const plan = {};
  for (const [label,key] of [['Done when','acceptance'],['Verify','check'],['Do NOT','limits'],['Ask if','ask']]) {
    const value = clean(field(brief,`${label}:`));
    if (value && !/^none\.?$/i.test(value)) plan[key] = value;
  }
  if (!/attempt|revision/i.test(conflict)) {
    for (const label of ['Result','Verify','Evidence','Left']) {
      const value = clean(field(body,`${label}:`));
      if (value && !/^none\.?$/i.test(value)) briefFields[label] = value;
    }
  }
  return {
    id: heading[1], title: clean(heading[2]), agent: clean(meta[1]), status, report: clean(report),
    lane, issue, step, files, events, updated: mtimeMs, done: completed.size, total: items.size,
    attempt: attempt && /^[\w-]+$/.test(revision) ? `${attempt}-${revision}` : '',
    brief: briefFields, goal:clean(field(brief,'Goal:')), why:clean(field(brief,'Why:')),
    ...(Object.keys(plan).length ? {plan} : {}),
  };
}

module.exports = {parseTask};
