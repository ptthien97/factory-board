'use strict';
const $ = selector => document.querySelector(selector);
const lanes = {planned:'Planned', running:'In progress', review:'Review', blocked:'Needs attention', done:'Done'};
// The guide's outer loop. Stored task states stay independent of Git operations.
const stages = [
  ['blocked','Signal','Issues & questions'],
  ['planned','Intent','Planned work'],
  ['running','Build','In progress'],
  ['review','Verify','Awaiting review'],
  ['done','Merge','Accepted tasks'],
];
const labels = {'>':'Next', x:'Checked', '~':'Progress', '!':'Problem', '?':'Question'};
const dialog = $('dialog');
let state = {tasks:[], changes:[]};
let view = 'tasks', selected, paused = false, fetching = false;
function requestedProject() {
  return /^#(all|archive|[a-f0-9]{1,12})$/.test(location.hash) ? location.hash.slice(1) : '';
}
let project = requestedProject(), projectVersion = 0, globalTag = '';

function ticketLabel(t) {
  return t.projectName ? `${t.projectName} · ${t.id}` : t.id;
}

function node(type, text, className) {
  const el = document.createElement(type);
  if (text != null) el.textContent = text;
  if (className) el.className = className;
  return el;
}
function age(timestamp) {
  if (!timestamp) return '—';
  const minutes = Math.floor((Date.now() - timestamp) / 60000);
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h ago`;
  return `${Math.floor(minutes / 1440)}d ago`;
}
function matched(task) {
  return state.changes.filter(({file}) => task.files.some(f => file === f || (f.endsWith('/') && file.startsWith(f))));
}
function fileRow(change) {
  const row = node('div', null, 'file');
  row.append(node('b',change.status), node('span',change.file), node('time',age(change.updated)));
  return row;
}
function detail() {
  const task = state.tasks.find(t => t.key === selected);
  if (!task) return dialog.close();
  $('#title').textContent = task.title;
  $('#meta').textContent = `${ticketLabel(task)} · ${stages.find(([key])=>key===task.lane)[1]} · ${lanes[task.lane]}`;
  const detail = $('#details');
  const files = matched(task);
  detail.replaceChildren(node('p', `${task.agent} · ${task.done}/${task.total} steps · ${age(task.updated)}`),
    node('strong',task.issue || (task.lane === 'review' ? 'Awaiting acceptance' : '')));
  if (task.projectId && !replaying && project!=='archive') {
    const open = node('button',`Open ${task.projectName}`,'open-project');
    open.onclick = ()=>{ location.hash=task.projectId; };
    detail.append(open);
  }
  if (replaying) detail.append(node('p','Illustrative replay · return to live mode for the agent prompt.','notice'));
  else guide(task,detail);
  evidence(task,detail);
  if (task.lane==='done') detail.append(node('p','Accepted in the task record. Git merge status is unknown.','notice'));
  if (files.length) detail.append(node('h3', 'Workspace changes in scope'), ...files.map(fileRow));
  detail.append(node('h3', 'Current attempt · newest first'));
  const list = node('ul');
  for (const {kind,text} of task.events.toReversed()) list.append(node('li',`${labels[kind]} · ${text}`));
  detail.append(list.children.length ? list : node('p','Waiting for the first checkpoint.'));
}
// Leave unchanged rows attached so their animations, focus and images survive.
function place(parent,child,before=null) {
  if (parent.moveBefore && parent.isConnected && child.isConnected) parent.moveBefore(child,before);
  else parent.insertBefore(child,before);
}
function arrange(parent,children) {
  let cursor = parent.firstElementChild;
  for (const child of children) {
    if (cursor===child) cursor=cursor.nextElementSibling;
    else place(parent,child,cursor);
  }
  while (cursor) {
    const next = cursor.nextElementSibling;
    cursor.remove();
    cursor = next;
  }
}
function ticketNote(t) {
  switch (t.lane) {
    case 'blocked': return t.brief?.Left || t.issue || t.why;
    case 'planned': return t.plan?.acceptance || t.goal;
    case 'running': return t.step || t.events.at(-1)?.text;
    case 'review': return t.brief?.Verify || t.brief?.Evidence || t.step || 'Check the reported result';
    case 'done': return t.brief?.Result;
  }
}
function card(t,previous) {
  const el = previous || node('button',null,'card');
  if (el.task===t) {
    el.querySelector('time').textContent=age(t.updated);
    return el;
  }
  el.task = t;
  const mascot = bot(t,el.querySelector('.bot'));
  el.replaceChildren();
  el.removeAttribute('title');
  el.dataset.key = t.key;
  const meta = node('span',null,'byline');
  meta.append(node('span',t.projectName || t.id,'ticket-id'),node('time',age(t.updated)));
  el.append(meta);
  if (t.projectName) el.append(node('small',t.id,'local-id'));
  el.append(node('strong',t.title));
  const note = ticketNote(t);
  if (note) {
    el.title = note;
    el.append(node('span',note,'flag'));
  }
  if (t.images?.length) {
    const img = new Image();
    img.alt = `${t.images.length} screenshots`;
    img.src = t.images[0].url;
    img.loading = 'lazy';
    img.className = 'preview';
    img.onerror = ()=>img.remove();
    el.append(img);
  }
  const footer = node('span',null,'byline');
  const proof = t.brief?.Verify || t.brief?.Evidence || t.images?.length;
  const indicator = node('span',null,'bars');
  indicator.title = `${t.done}/${t.total} steps`;
  indicator.setAttribute('aria-label',indicator.title);
  for (let i=0;i<3;i++) indicator.append(node('i',null,t.total && t.done/t.total>i/3?'filled':''));
  footer.append(indicator,node('span',t.agent,'owner'),node('span',proof ? 'Evidence ↗' : `${t.done}/${t.total} steps`));
  if (t.total && (t.lane==='running'||t.lane==='review')) {
    const progress = node('progress');
    progress.max = t.total;
    progress.value = t.done;
    progress.setAttribute('aria-label','Completed steps');
    el.append(progress);
  }
  el.append(footer);
  if (t.lane==='running') {
    const keys = node('i','</>','keystrokes');
    keys.setAttribute('aria-hidden','true');
    el.append(keys);
  }
  el.append(mascot);
  el.onclick = () => inspect(t);
  return el;
}
// Reserve the landing spot and move the original button. The hand and card
// share a transform so the grip stays attached through the jump.
function fly(el, before, after, speed, direction, size) {
  const mascot = el.querySelector('.bot');
  const slot = node('div',null,'ticket-slot');
  slot.style.height = `${after.height}px`;
  el.before(slot);
  const holder = node('div',null,`carry ${el.parentNode.dataset.lane}${direction<0?' reverse':''}`);
  holder.style.width = `${after.width}px`;
  $('#flights').append(holder);
  place(holder,el);
  mascot.classList.add('flight');
  // The glove's center sits about two thirds down the mascot.
  const grab = `translate(${direction<0 ? -after.width+size+12 : 5}px,${-after.height+size*.34+8}px)`;
  const dx = after.x-before.x;
  const lift = Math.max(0,Math.min(before.y-42,after.y-42,46+Math.abs(dx)*.04));
  const duration = flightDuration;
  const frame = (x,y,angle,offset)=>({transform:`translate(${x}px,${y}px) rotate(${angle}deg)`,offset});
  const arc = Array.from({length:41},(_,i)=>{
    const t = i/40;
    const travel = t*t*(3-2*t);
    const height = Math.sin(t*Math.PI)**2;
    const x = before.x+dx*travel;
    const y = before.y+(after.y-before.y)*travel-lift*height;
    return frame(x,y,-direction*4*height,.21+.57*t);
  });
  const ride = holder.animate([
    frame(before.x,before.y,0,0),...arc,
    frame(after.x,after.y+1.5,direction*.35,.825),
    frame(after.x,after.y,0,.9),frame(after.x,after.y,0,1)
  ],{duration,fill:'both'});
  const glove = node('i',null,'grip');
  mascot.append(glove);
  const hold = glove.animate([{opacity:0},{opacity:1,offset:.2},{opacity:1,offset:.8},{opacity:0,offset:.85},{opacity:0}],
    {duration,fill:'both'});
  const jump = mascot.animate([
    {transform:'none',offset:0},
    {transform:'scale(1.08,.87)',offset:.055,easing:'cubic-bezier(.25,.08,.26,1)'},
    {transform:grab,offset:.2},
    {transform:grab,offset:.82,easing:'cubic-bezier(.48,0,.72,.96)'},
    {transform:'scale(1.1,.9)',offset:.95},
    {transform:'none',offset:1}
  ],{duration,fill:'both'});
  for (const animation of [jump,ride,hold]) {
    animation.boardMotion = true;
    animation.playbackRate = speed;
  }
  const scrollLeft = $('#content').scrollLeft;
  mascot.landingMoved = ()=>{
    const rect = slot.getBoundingClientRect();
    return Math.abs($('#content').scrollLeft-scrollLeft)>1 || Math.abs(rect.y-after.y)>1;
  };
  mascot.land = ()=>{
    jump.onfinish=null;
    for (const motion of [jump,ride,hold]) motion.cancel();
    glove.remove();
    mascot.classList.remove('flight');
    place(slot.parentNode,el,slot);
    slot.remove();
    holder.remove();
    delete mascot.land;
    delete mascot.landingMoved;
    if (el.closest('.done')) {
      el.classList.add('celebrate');
      setTimeout(()=>el.classList.remove('celebrate'),900/speed);
    }
  };
  jump.onfinish=mascot.land;
}
function landAll() {
  for (const mascot of document.querySelectorAll('.flight')) mascot.land();
  for (const lane of document.querySelectorAll('.lane')) {
    for (const animation of lane.getAnimations()) if (animation.boardMotion) animation.cancel();
  }
}
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
reducedMotion.addEventListener('change',()=>{
  if (!reducedMotion.matches) return;
  landAll();
  for (const el of document.querySelectorAll('.card,#plot polyline,.mark')) {
    for (const animation of el.getAnimations()) animation.cancel();
  }
});
function render(motion = false) {
  closeActions();
  landAll();
  const active = document.activeElement.dataset.key;
  const form = composers.get(project);
  const editing = form?.contains(document.activeElement) ? document.activeElement : null;
  const root = $('#content');
  const archived = project==='archive';
  $('#changes').hidden = project==='all' || archived;
  const cards = new Map([...root.querySelectorAll('.card')].map(el=>[el.dataset.key,el]));
  const prior = new Map();
  const animate = motion && !reducedMotion.matches;
  if (animate) {
    for (const [key,el] of cards) prior.set(key,{rect:el.getBoundingClientRect(),lane:el.parentNode.dataset.lane});
  }
  crew(state.tasks);
  if (!replaying) overview();
  activity(state.tasks);
  const query = $('#search').value.trim().toLowerCase();
  for (const id of ['tasks','changes','analytics']) {
    if (id!=='analytics') $(`#${id} span`).textContent = state[id].length;
    $(`#${id}`).setAttribute('aria-pressed', id === view);
  }
  $('h1').textContent = {tasks:archived?'Archive':'Board',changes:'Changes',analytics:'Activity'}[view];
  $('#task-box').hidden = view==='analytics';
  searchLabel();
  $('#replay').hidden = view!=='tasks' || archived;
  $('#speed').hidden = view!=='tasks' || archived;
  $('#jump').hidden = view!=='tasks' || archived;
  $('#caption').hidden = !replaying && view!=='analytics';
  $('main').dataset.view = view;
  if (view!=='tasks' || !root.classList.contains('lanes')) {
    root.replaceChildren();
    root.className = '';
  }
  if (view==='analytics') {
    $('#hint').textContent = 'Each square represents a logged update. The line counts confirmed steps, including repeat checks.';
    return;
  }
  if (view === 'changes') {
    $('#hint').textContent = 'Git working tree · M modified, A added, D deleted, ?? untracked. Times show last file edits.';
    if (state.gitAvailable === false) {
      root.append(node('p','Git unavailable for this project. Saved task records are still available.', 'empty'));
      return;
    }
    const files = state.changes.filter(c => c.file.toLowerCase().includes(query));
    root.append(...files.map(fileRow));
    if (!files.length) root.append(node('p',query ? 'No matching files.' : 'Working tree clean.', 'empty'));
    return;
  }
  $('#hint').textContent = '';
  const tasks = state.tasks.filter(t => !query || [
    t.title,t.agent,ticketLabel(t),ticketNote(t),t.issue,t.step,lanes[t.lane],
    stages.find(([key])=>key===t.lane)[1],...t.files
  ].some(s => s?.toLowerCase().includes(query)));
  if (archived) {
    root.className = 'archive';
    root.append(...tasks.map(t=>card(t,cards.get(t.key))));
    $('#hint').textContent = tasks.length ? `${tasks.length} accepted tasks · Last updated over 7 days ago`
      : query ? 'No matching tasks.' : 'No archived tasks.';
    return;
  }
  if (!tasks.length && !localDrafts().some(d=>`${d.title} ${d.type} draft`.toLowerCase().includes(query)))
    $('#hint').textContent = query ? 'No matching tasks.' : 'No assignments for this project yet.';
  root.className = 'lanes';
  for (const [lane,title,description] of stages) {
    const group = root.querySelector(`.lane.${lane}`) || node('section',null,`lane ${lane}`);
    const items = tasks.filter(t => t.lane === lane);
    const notes = lane==='blocked' && !replaying && project
      ? localDrafts().filter(d=>`${d.title} ${d.type} draft`.toLowerCase().includes(query)) : [];
    if (urgentFirst.has(project) && lane==='blocked' && !replaying) {
      const urgency = t=>t.issue==='Awaiting answer'?2:t.issue==='Blocked'?1:0;
      items.sort((a,b)=>urgency(b)-urgency(a));
      notes.sort((a,b)=>Number(b.urgent)-Number(a.urgent));
    }
    const jump = $(`#jump [data-lane="${lane}"]`);
    jump.setAttribute('aria-label',`${title} · ${items.length} tasks`);
    jump.title = `${title} · ${items.length}`;
    const bar = stageHeader(lane,title,description,items,notes);
    let list = group.querySelector('.tickets');
    if (!list) {
      list = node('div',null,'tickets');
      list.dataset.lane = lane;
      group.append(bar,list);
      root.append(group);
    } else group.firstElementChild.replaceWith(bar);
    const rows = [];
    if (lane==='blocked' && form && !replaying && project) {
      rows.push(form);
      bar.querySelector('.add-ticket').setAttribute('aria-expanded','true');
    }
    rows.push(...notes.map(draftCard),...items.map(t=>card(t,cards.get(t.key))));
    if (!items.length && !notes.length) rows.push(node('p',query?'No matches':'No tickets','empty'));
    arrange(list,rows);
    if (replaying && items[0] && prior.get(items[0].key)?.lane!==lane) list.scrollTop=0;
  }
  if (editing?.isConnected) editing.focus({preventScroll:true});
  const scrollStart = root.scrollLeft;
  if (replaying && state.tasks[0]) followLane($(`.lane.${state.tasks[0].lane}`));
  const pan = root.scrollLeft-scrollStart;
  if (active) [...root.querySelectorAll('button')].find(b => b.dataset.key === active)?.focus({preventScroll:true});
  if (!prior.size) return;
  const positions = [...root.querySelectorAll('.card')].map(el=>[el,el.getBoundingClientRect(),el.querySelector('.bot').offsetWidth]);
  for (const [el,after,size] of positions) {
    const previous = prior.get(el.dataset.key);
    const before = previous?.rect;
    if (!before) continue;
    const x = before.x-after.x-pan, y = before.y-after.y;
    const move = previous.lane!==el.parentNode.dataset.lane;
    if (!move && !x && !y) continue;
    if (move) {
      if (after.top<innerHeight && after.bottom>0 && after.right>0 && after.left<innerWidth) {
        const from = stages.findIndex(([lane])=>lane===previous.lane);
        const to = stages.findIndex(([lane])=>lane===el.parentNode.dataset.lane);
        fly(el,before,after,replaying?replaySpeed:1,Math.sign(to-from),size);
      }
      continue;
    }
    if (after.bottom<0 || after.top>innerHeight || after.right<0 || after.left>innerWidth) continue;
    const slide = el.animate([
      {transform:`translate(${x}px,${y}px)`},{transform:'none'}
    ],{duration:480,easing:'cubic-bezier(.25,.85,.24,1)'});
    slide.boardMotion = true;
    slide.playbackRate = replaying ? replaySpeed : 1;
  }
  // The destination has already been measured. Move the lanes underneath
  // the carried ticket only between pickup and release, on its timeline.
  if (pan && $('.flight')) {
    for (const lane of root.children) {
      const travel = lane.animate([
        {transform:`translateX(${pan}px)`,offset:0},
        {transform:`translateX(${pan}px)`,offset:.21,easing:'cubic-bezier(.33,0,.67,1)'},
        {transform:'none',offset:.78}
      ],flightDuration);
      travel.boardMotion = true;
      travel.playbackRate = replaySpeed;
    }
  }
}
function sync(message, live = false) {
  $('#sync').textContent = message;
  $('#sync').dataset.live = live ? 'yes' : 'no';
}
async function refresh() {
  if (fetching || paused || replaying || $('.actions')) return;
  fetching = true;
  const version = projectVersion;
  try {
    const headers = {'X-Factory-Board':'1'};
    if (project) headers['X-Factory-Project'] = project;
    if (globalTag) headers['If-None-Match'] = globalTag;
    const response = await fetch('/state',{headers, signal:AbortSignal.timeout(8000)});
    if (version!==projectVersion || paused || replaying || $('.actions')) return;
    if (response.status===304) return sync('Live · 3s',true);
    if (response.status === 404 && project) {
      location.hash = project==='all' ? '' : 'all';
      return;
    }
    if (!response.ok) throw Error();
    const latest = await response.json();
    if (paused || replaying || version !== projectVersion || $('.actions')) return;
    // Cost ticks should not reset the user's open menus or ticket focus.
    const changed = JSON.stringify({...latest,usage:undefined}) !== JSON.stringify({...state,usage:undefined});
    const usageChanged = JSON.stringify(latest.usage) !== JSON.stringify(state.usage);
    if (latest.projects && changed) projectPicker.update(latest);
    const previousTask = state.tasks.find(t=>t.key===selected);
    const previousFiles = previousTask && matched(previousTask);
    if (latest.project===state.project) {
      const saved = new Map(state.tasks.map(t=>[t.key,t]));
      latest.tasks = latest.tasks.map(t=>{
        const prior = saved.get(t.key);
        return prior && JSON.stringify(t)===JSON.stringify(prior) ? prior : t;
      });
    }
    project = latest.project || '';
    state = latest;
    if (changed) {
      render(true);
      const currentTask = state.tasks.find(t=>t.key===selected);
      if (dialog.open && (JSON.stringify(previousTask)!==JSON.stringify(currentTask) ||
        currentTask && JSON.stringify(previousFiles)!==JSON.stringify(matched(currentTask)))) detail();
    } else if (usageChanged) overview();
    globalTag = response.headers.get('ETag') || '';
    sync('Live · 3s',true);
  } catch {
    if (!paused && !replaying && !$('.actions')) sync('Offline · retrying');
  } finally {
    fetching = false;
    if (version !== projectVersion) refresh();
  }
}
window.addEventListener('hashchange',switchProject);
function switchProject() {
  const next = requestedProject();
  if (next===project) return;
  if (dialog.open) dialog.close();
  $('.compose')?.remove();
  closeActions();
  landAll();
  project = next;
  projectPicker.close();
  projectPicker.select(next);
  globalTag = '';
  projectVersion++;
  if (project==='archive' || state.project==='archive' || (project==='all' && view==='changes')) view='tasks';
  $('#changes').hidden = project==='all' || project==='archive';
  paused = false;
  pauseLabel();
  stopReplay(false);
  suits.clear();
  state = {tasks:[],changes:[]};
  $('#search').value = '';
  $('#crew-search').value = '';
  $('#activity').hidden = true;
  $('#overview').hidden = true;
  $('#overview').open = false;
  $('#cost-detail').replaceChildren();
  $('#jump').hidden = true;
  $('#caption').hidden = true;
  $('#crew').replaceChildren();
  $('#focus').hidden = true;
  $('#replay').disabled = true;
  $('#speed').disabled = true;
  $('#content').replaceChildren();
  $('#hint').textContent = 'Loading project…';
  sync('Loading…');
  refresh();
}
$('#replay').onclick = replay;
$('#speed').onclick = changeSpeed;
wireControls();
for (const id of ['tasks','changes','analytics']) $(`#${id}`).onclick = () => {
  stopReplay();
  view = id;
  $('#search').value = '';
  render();
};
$('#search').oninput = () => {
  render();
  const lane = $('#content .lane:has(.card,.draft)');
  if (lane) followLane(lane);
};
$('#crew-search').oninput = () => crew(state.tasks);
function searchLabel() {
  $('#search').placeholder = matchMedia('(max-width:475px)').matches ? 'Search' : view==='tasks' ? 'Search tickets' : 'Search files';
}
function sidebarLabel() {
  const expanded = matchMedia('(max-width:1000px)').matches ? document.body.classList.contains('crew-open') : !document.body.classList.contains('compact');
  $('#collapse').setAttribute('aria-expanded',String(expanded));
  $('#collapse').title = expanded ? 'Collapse the sidebar' : 'Expand the sidebar';
  $('#collapse').setAttribute('aria-label',$('#collapse').title);
}
window.addEventListener('resize',()=>{ landAll(); searchLabel(); sidebarLabel(); });
$('#content').addEventListener('scroll',()=>{
  for (const mascot of document.querySelectorAll('.flight')) {
    if (mascot.landingMoved()) mascot.land();
  }
},true);
$('#overview').addEventListener('toggle',landAll);
sidebarLabel();
$('#collapse').onclick = () => {
  landAll();
  document.body.classList.toggle(matchMedia('(max-width:1000px)').matches?'crew-open':'compact');
  sidebarLabel();
};
document.addEventListener('keydown',event=>{
  if (dialog.open || event.metaKey || event.ctrlKey || event.altKey || event.target.matches('input,select')) return;
  if (event.key==='/' && !$('#task-box').hidden) {
    event.preventDefault();
    $('#search').focus();
  }
});
function followLane(lane) {
  const root = $('#content');
  if (root.scrollWidth <= root.clientWidth) return;
  root.scrollLeft += lane.getBoundingClientRect().left - root.getBoundingClientRect().left - (root.clientWidth-lane.clientWidth)/2;
}
for (const [lane,title] of stages) {
  const jump = node('button',title);
  jump.dataset.lane = lane;
  jump.onclick = () => followLane($(`.lane.${lane}`));
  $('#jump').append(jump);
}
$('#close').onclick = () => dialog.close();
// Dismiss on click so a touch release cannot activate the row underneath.
dialog.addEventListener('click',event=>{
  if (event.target===dialog && event.clientX<dialog.getBoundingClientRect().left) dialog.close();
});
dialog.onclose = () => {
  [...document.querySelectorAll('#content .card')].find(b => b.dataset.key === selected)?.focus({preventScroll:true});
  selected = null;
};
function pauseLabel() {
  const frozen = replaying ? replayPaused : paused;
  if (replaying && replayTimer) {
    if (frozen) replayTimer.pause();
    else if (replayTimer.playState==='paused') replayTimer.play();
  }
  $('#pause').textContent = frozen ? '▶' : 'Ⅱ';
  $('#pause').title = `${frozen?'Resume':'Pause'} ${replaying?'replay':'updates'}`;
  $('#pause').setAttribute('aria-label',$('#pause').title);
  document.body.classList.toggle('paused',frozen);
  for (const anim of document.querySelectorAll('.flight,.card,.carry,.grip,.lane')) {
    for (const movement of anim.getAnimations()) {
      if (frozen) movement.pause();
      else if (movement.playState==='paused') movement.play();
    }
  }
}
$('#pause').onclick = () => {
  if (replaying) {
    replayPaused = !replayPaused;
    pauseLabel();
    sync(replayPaused?'Replay paused':'Replay');
    return;
  }
  paused = !paused;
  pauseLabel();
  if (paused) sync('Paused');
  else refresh();
};
document.onvisibilitychange = () => { if (!document.hidden) refresh(); };
setInterval(() => { if (!document.hidden) refresh(); }, 3000);
setInterval(() => { if (!paused && !replaying && !document.hidden && !dialog.open && !$('.actions')) render(); }, 60000);
refresh();
