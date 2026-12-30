'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {homedir} = require('node:os');
const {createHash, randomUUID} = require('node:crypto');
const {z} = require('zod');

const home = ()=>process.env.FACTORY_BOARD_HOME || path.join(homedir(),'.factory-board');
const slug = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/);
const line = z.string().regex(/^[^\r\n\u2028\u2029]+$/).trim().min(1).max(240);
const schema = z.strictObject({
  project:slug, id:slug, agent:line, title:line,
  stage:z.enum(['signal','intent','build','verify','merge']),
  note:line, evidence:line.optional()
});
const lanes = {signal:'blocked',intent:'planned',build:'running',verify:'review',merge:'done'};
const digest = s=>createHash('sha256').update(s).digest('hex');
const keyOf = t=>digest(JSON.stringify([t.project,t.id]));

function save(input,dir=home()) {
  const task = schema.parse(input);
  if (task.stage==='merge' && !task.evidence) throw Error('Acceptance evidence required');
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const dest = path.join(dir,`${keyOf(task)}.json`);
  const temp = path.join(dir,`${randomUUID()}.tmp`);
  fs.writeFileSync(temp,JSON.stringify(task),{flag:'wx',mode:0o600});
  fs.renameSync(temp,dest);
  return {project:task.project,id:task.id,stage:task.stage};
}

function record(t,updated) {
  const lane = lanes[t.stage];
  const complete = lane==='done';
  const kind = {blocked:'!',planned:'>',running:'~',review:'~',done:'x'}[lane];
  return {
    id:t.id, projectSlug:t.project, key:keyOf(t).slice(0,16), agent:t.agent,title:t.title,lane,updated,
    issue:lane==='blocked'?t.note:'',step:t.note,events:[{kind,text:t.note}],files:[],
    done:Number(complete), total:1, goal:lane==='planned'?t.note:'',
    brief:{Result:complete?t.note:'',Evidence:t.evidence || ''}, images:[]
  };
}

function sharedProjects(dir=home()) {
  const groups = new Map();
  if (!fs.existsSync(dir)) return [];
  for (const file of fs.readdirSync(dir,{withFileTypes:true})) {
    if (!file.isFile() || !/^[a-f0-9]{64}\.json$/.test(file.name)) continue;
    const source = path.join(dir,file.name);
    try {
      const stat = fs.statSync(source);
      if (stat.size>8192) continue;
      const t = schema.parse(JSON.parse(fs.readFileSync(source,'utf8')));
      if (`${keyOf(t)}.json`!==file.name || (t.stage==='merge' && !t.evidence)) continue;
      if (!groups.has(t.project)) groups.set(t.project,[]);
      groups.get(t.project).push(record(t,stat.mtimeMs));
    } catch { /* A partially restored record must not hide the other projects. */ }
  }
  return [...groups].map(([name,tasks])=>{
    tasks.sort((a,b)=>b.updated-a.updated);
    return {tasks,summary:{name,id:digest(`shared:${name}`).slice(0,12),updated:tasks[0].updated,count:tasks.length}};
  });
}

if (require.main===module) {
  try {
    console.log(JSON.stringify(save(JSON.parse(fs.readFileSync(0,'utf8')))));
  } catch {
    console.error('Cannot save task. Check the JSON fields, merge evidence and storage permissions.');
    process.exitCode=1;
  }
}
module.exports = {schema,save,record,sharedProjects};
