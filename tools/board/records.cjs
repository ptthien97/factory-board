'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {homedir} = require('node:os');
const {createHash} = require('node:crypto');
const {parseTask} = require('./task.cjs');

const root = fs.realpathSync(path.join(__dirname, '../..'));
const base = process.env.OC_TASK_HOME ?? path.join(homedir(), '.local/share/opencode/tasks');
const digest = value => createHash('sha256').update(value).digest('hex');
const folder = repo => `${path.basename(repo)}-${digest(repo).slice(0,12)}`;
const cache = new Map();

// Jev scores for six synthetic situations; no per-refresh API call.
const priority = {question:3.97, blocked:3.85, review:2.99, planned:1.55, running:0.97, done:0.01};
function rank(tasks) {
  const states = tasks.map(t => t.issue === 'Awaiting answer' ? 'question' : t.lane);
  return states.sort((a,b) => priority[b] - priority[a])[0] || 'done';
}

function ledger(dir,seen) {
  const tasks = [];
  let owner;
  for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
    if (!entry.isFile() || entry.name === 'INDEX.md' || !entry.name.endsWith('.md')) continue;
    const file = path.join(dir, entry.name);
    seen.add(file);
    const stat = fs.statSync(file);
    let row = cache.get(file);
    if (!row || row.ctime !== stat.ctimeMs || (row.task.lane === 'running' && Date.now()-stat.mtimeMs > 3600000)) {
      const source = fs.readFileSync(file,'utf8');
      const repo = source.split('\n',3)[2]?.match(/^Repo root: (.+)$/)?.[1];
      if (!repo || !path.isAbsolute(repo) || folder(repo) !== path.basename(dir)) continue;
      const task = parseTask(source.replaceAll(homedir() + '/', '~/'),stat.mtimeMs);
      if (!task) continue;
      task.key = digest(entry.name).slice(0,16);
      row = {task,ctime:stat.ctimeMs,repo};
      cache.set(file,row);
    }
    owner = row.repo;
    tasks.push(row.task);
  }
  return {owner,tasks:tasks.sort((a,b)=>b.updated-a.updated)};
}

function projects(source = base) {
  const seen = new Set();
  const folders = fs.existsSync(source) ? fs.readdirSync(source,{withFileTypes:true})
    .filter(d => d.isDirectory() && /-[a-f0-9]{12}$/.test(d.name)).map(d => d.name) : [];
  const result = [];
  for (const name of folders) {
    const {owner,tasks} = ledger(path.join(source,name),seen);
    if (!tasks.length) continue;
    const summary = {id:name.slice(-12),name:path.basename(owner),state:rank(tasks),updated:tasks[0].updated,count:tasks.length};
    result.push({summary,owner,tasks});
  }
  for (const file of cache.keys()) if (!seen.has(file)) cache.delete(file);
  if (!result.some(p=>p.owner===root)) result.push({owner:root,tasks:[],
    summary:{id:folder(root).slice(-12),name:path.basename(root),state:'done',updated:0,count:0}});
  return result.sort((a,b) => priority[b.summary.state]-priority[a.summary.state] || b.summary.updated-a.summary.updated);
}
function readTasks() {
  const dir = path.join(base,folder(root));
  return fs.existsSync(dir) ? ledger(dir,new Set()).tasks : [];
}

if (require.main === module) {
  const tasks = readTasks();
  const issues = tasks.filter(t => t.issue || t.lane === 'review');
  for (const t of issues) console.log(`${t.id} · ${t.title}: ${t.issue || 'Reported done; awaiting acceptance'}`);
  console.log(`${issues.length} of ${tasks.length} local tasks need attention.`);
  if (process.argv.includes('--strict') && issues.length) process.exitCode = 1;
}
module.exports = {root, readTasks, projects, rank, folder};
