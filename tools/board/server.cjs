'use strict';
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const {createHash} = require('node:crypto');
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const {root, projects, rank} = require('./records.cjs');
const {projectUsage} = require('./usage.cjs');
const {sharedProjects} = require('../../task.cjs');
const git = promisify(execFile);
const host = '127.0.0.1';
const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/board.css', ['board.css', 'text/css']],
  ['/board.js', ['board.js', 'text/javascript']],
  ['/activity.js', ['activity.js', 'text/javascript']],
  ['/crew.js', ['crew.js', 'text/javascript']],
  ['/controls.js', ['controls.js', 'text/javascript']],
  ['/inter.woff2', ['../../assets/inter.woff2','font/woff2']],
  ['/logo.svg', ['../../assets/logo.svg', 'image/svg+xml']],
]);
async function changes(repo = root) {
  if (!fs.existsSync(path.join(repo,'.git')) || fs.realpathSync(repo) !== repo) return null;
  const {stdout} = await git('git', ['--no-optional-locks', '-c','core.fsmonitor=false','status', '--porcelain=v1',
    '--no-renames', '--untracked-files=all', '-z'], {cwd: repo, timeout: 5000});
  return stdout.split('\0').filter(Boolean).map(record => {
    const file = record.slice(3);
    const updated = fs.lstatSync(path.join(repo, file), {throwIfNoEntry: false})?.mtimeMs || 0;
    return {file, status: record.slice(0, 2).trim(), updated};
  }).sort((a, b) => b.updated - a.updated);
}

// Only explicitly attached, attempt-specific PNGs. Never resolve paths from log text.
function attachments(repo,task) {
  if (!/^[0-9a-f]{16}$/.test(task.key) || !/^\d+-[\w-]+$/.test(task.attempt)) return [];
  const dir = path.join(repo,'.agent-evidence',task.key,task.attempt);
  try {
    if (fs.realpathSync(dir) !== dir) return [];
    return fs.readdirSync(dir,{withFileTypes:true})
      .filter(f=>f.isFile() && /^[\w-]+\.png$/i.test(f.name))
      .map(f=>f.name).sort().map(name=>{
        const file = path.join(dir,name);
        const stat = fs.lstatSync(file);
        return {file, name, stat, token:`${task.key}/${task.attempt}/${stat.mtimeMs}/${name}`};
      }).filter(({stat})=>stat.isFile() && stat.nlink===1 && stat.size<=8*1024*1024);
  } catch { return []; }
}
function withEvidence(project, task) {
  if (!project.owner) return task;
  const images = attachments(project.owner,task)
    .map(({token,name})=>({url:`/evidence/${project.summary.id}/${token}`,name}));
  return {...task,images};
}

// The ledger stores a last update, not a separate acceptance timestamp.
// Keep the archive reversible: no file moves and no changes to cached rows.
function projectWindow(list, archive, now=Date.now()) {
  const day = 86400000;
  const result = [];
  for (const p of list) {
    if (!archive && p.summary.updated < now-14*day) continue;
    const tasks = p.tasks.filter(t=>(t.lane==='done' && t.updated < now-7*day)===archive);
    if (!tasks.length) continue;
    result.push({...p,tasks,summary:{...p.summary,count:tasks.length,state:rank(tasks)}});
  }
  return result;
}

function allProjects(list,usage) {
  const projects = list.map(p=>p.summary);
  const tasks = list.flatMap(p=>{
    const {id,name} = p.summary;
    const projectName = projects.some(q=>q.name===name && q.id!==id) ? `${name} · ${id.slice(0,5)}` : name;
    // The original key still identifies the evidence folder inside its repo.
    return p.tasks.map(t=>({...withEvidence(p,t),key:`${id}:${t.key}`,projectId:id,projectName}));
  });
  tasks.sort((a,b)=>b.updated-a.updated);
  return {projects,project:'all',tasks,usage,changes:[],gitAvailable:false};
}

async function snapshot(id, image) {
  const records = sharedProjects();
  if (process.env.FACTORY_BOARD_OPENCODE==='1') records.push(...projects());
  records.sort((a,b)=>b.summary.updated-a.summary.updated);
  if (image) {
    const current = records.find(p=>p.summary.id===id);
    const task = current?.tasks.find(t=>t.key===image.split('/')[0]);
    const attachment = task && current.owner && attachments(current.owner,task).find(a=>a.token===image);
    if (!attachment) return null;
    const fd = fs.openSync(attachment.file,fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const stat = fs.fstatSync(fd);
      if (stat.ino !== attachment.stat.ino || stat.dev !== attachment.stat.dev || stat.nlink !== 1) return null;
      const bytes = fs.readFileSync(fd);
      return bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')) ? bytes : null;
    } finally { fs.closeSync(fd); }
  }
  const now = Date.now();
  const list = projectWindow(records,false,now);
  const archive = projectWindow(records,true,now);
  const archiveCount = archive.reduce((total,p)=>total+p.tasks.length,0);
  if (id==='archive') {
    return {...allProjects(archive,null),project:'archive',projects:list.map(p=>p.summary),archiveCount};
  }
  const current = list.find(p => p.summary.id === id);
  if (id==='all' || !id) {
    const owners = list.map(p=>p.owner).filter(Boolean);
    return {...allProjects(list,owners.length ? projectUsage(owners) : null),archiveCount};
  }
  if (!current) return null;
  const pendingFiles = current.owner ? changes(current.owner).catch(() => null) : null;
  const usage = current.owner ? projectUsage(current.owner) : null;
  const files = await pendingFiles;
  const tasks = current.tasks.map(task=>withEvidence(current,task));
  return {projects:list.map(p => p.summary),project:current.summary.id,tasks,usage,archiveCount,
    changes:files || [],gitAvailable:files !== null};
}

function board(load = snapshot) {
  return http.createServer(async (req, res) => {
    const authority = `${host}:${req.socket.localPort}`;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    if (req.headers.host !== authority || (req.headers.origin && req.headers.origin !== `http://${authority}`))
      return res.writeHead(403).end();
    if (req.method !== 'GET') return res.writeHead(405).end();
    try {
      const image = req.url.match(/^\/evidence\/([a-f0-9]{12})\/([a-f0-9]{16}\/\d+-[\w-]+\/[\d.]+\/[\w-]+\.png)$/i);
      if (image) {
        if (req.headers['sec-fetch-site'] !== 'same-origin') return res.writeHead(403).end();
        const bytes = await load(image[1],image[2]);
        if (!Buffer.isBuffer(bytes)) return res.writeHead(404).end();
        return res.writeHead(200,{'Content-Type':'image/png'}).end(bytes);
      }
      if (req.url === '/state') {
        if (req.headers['x-factory-board'] !== '1') return res.writeHead(403).end();
        const result = await load(req.headers['x-factory-project']);
        if (!result) return res.writeHead(404).end();
        const json = JSON.stringify(result);
        if (result.project==='all' || result.project==='archive') {
          const tag = `"${createHash('sha256').update(json).digest('hex')}"`;
          res.setHeader('ETag',tag);
          if (req.headers['if-none-match']===tag) return res.writeHead(304).end();
        }
        return res.writeHead(200, {'Content-Type': 'application/json'}).end(json);
      }
      const asset = assets.get(req.url);
      if (!asset) return res.writeHead(404).end();
      const file = path.join(__dirname, asset[0]);
      const body = fs.readFileSync(file);
      res.writeHead(200, {'Content-Type': asset[1].startsWith('text/') ? asset[1] + '; charset=utf-8' : asset[1]}).end(body);
    } catch (error) {
      console.error(error.message);
      res.writeHead(503).end('Board unavailable');
    }
  });
}

if (require.main === module) {
  const port = Number(process.env.PORT || 4197);
  board().listen(port, host, () => console.log(`Factory Board: http://${host}:${port}/`));
}
module.exports = {board, changes, snapshot, attachments, allProjects, projectWindow};
