'use strict';
function money(value, precise=false) {
  if (!Number.isFinite(value)) return '—';
  if (value > 0 && value < 0.000001) return '<$0.000001';
  const digits = precise || (value > 0 && value < .01) ? 6 : 2;
  return value.toLocaleString('en-US',{style:'currency',currency:'USD',maximumFractionDigits:digits});
}

function overview() {
  const {tasks,usage} = replaying ? original : state;
  $('#overview').hidden = !state.project || view==='changes' || state.project==='archive';
  if (state.project==='archive') return;
  const accepted = tasks.filter(t=>t.lane==='done').length;
  $('#accepted-count').textContent = `${accepted}/${tasks.length}`;
  $('#overview progress').max = tasks.length || 1;
  $('#overview progress').value = accepted;
  $('#blocked-count').textContent = tasks.filter(t=>t.lane==='blocked').length;
  $('#total-cost').textContent = money(usage?.total);
  const global = state.project==='all';
  for (const id of ['total-cost','call-count']) $(`#${id}`).parentElement.hidden = !usage;
  $('#last-cost').parentElement.hidden = global || !usage;
  $('#overview summary').title = usage ? 'Show model costs and recent calls' : 'Show usage availability';
  $('#count-label').textContent = global ? 'Sessions' : 'Calls';
  $('#call-count').textContent = (global ? usage?.sessions : usage?.calls)?.toLocaleString('en-US') ?? '—';
  const panel = $('#cost-detail');
  panel.replaceChildren();
  if (global) {
    panel.append(node('p',usage
      ? `Estimated cost across ${usage.projects} of ${state.projects.length} projects with local session data. Select a project for models and individual calls.`
      : 'No local session costs available.'));
    return;
  }
  const last = usage?.recent[0];
  $('#last-cost').textContent = money(last?.cost,true);
  $('#last-model').textContent = last?.model || (usage ? 'No calls' : 'Unavailable');
  if (!usage) {
    panel.append(node('p','No local OpenCode usage available for this project.'));
    return;
  }
  const byModel = node('section'), recent = node('section');
  byModel.append(node('h3','By model · all time'));
  recent.append(node('h3','Recent calls · local time'));
  function row(parent,label,detail,amount) {
    const line = node('div');
    const title = node('span',label);
    title.append(node('small',detail));
    line.append(title,node('b',amount));
    parent.append(line);
  }
  let itemized = 0;
  for (const {model,provider,calls,priced,cost} of usage.models) {
    itemized += cost;
    const count = `${calls.toLocaleString('en-US')} ${calls===1?'call':'calls'}`;
    const avg = priced ? ` · ${money(cost/priced,true)}/call` : '';
    const missing = calls>priced ? ` · ${calls-priced} unpriced` : '';
    row(byModel,model || 'Unknown model',`${provider || 'Unknown provider'} · ${count}${avg}${missing}`,priced ? money(cost,true) : '—');
  }
  if (Number.isFinite(usage.total) && Math.abs(usage.total-itemized)>=.000001)
    row(byModel,'Session difference','Project total minus itemized calls',money(usage.total-itemized,true));
  for (const {model,kind,at,cost} of usage.recent) {
    const time = new Date(at).toLocaleString('en-US',{month:'short',day:'numeric',hour:'numeric',minute:'2-digit',second:'2-digit'});
    row(recent,model || 'Unknown model',time+(kind==='compaction'?' · Compaction':''),money(cost,true));
  }
  if (!last) recent.append(node('p','No completed calls recorded.'));
  panel.append(node('p','OpenCode estimates for all local sessions in this project, including compactions. Provider charges may differ. $0 means zero recorded; — means unavailable.'),byModel,recent);
}

// Reconstruct a presentation from checkpoints. Lane timing is illustrative:
// oc-task stores current status, not the exact times of prior status changes.
function sequence(tasks) {
  return tasks.toReversed().flatMap(t => t.events.map((event,index)=>({t,event,index})));
}
function activity(tasks) {
  $('#activity').hidden = view !== 'analytics';
  $('#replay').disabled = !replaying && !tasks.some(t=>t.events.length);
  $('#speed').disabled = $('#replay').disabled;
  if (view!=='analytics') return;
  const events = sequence(tasks);
  const feed = $('#feed');
  feed.replaceChildren();
  if (view==='analytics') {
    feed.append(node('h2','Latest update per task'));
    for (const t of tasks) {
      const row = node('button');
      const entry = node('span');
      entry.append(node('b',`${ticketLabel(t)} · ${t.title}`),node('small',t.brief?.Result || t.events.at(-1)?.text || t.step || lanes[t.lane]));
      row.append(bot(t),entry,node('time',age(t.updated)));
      row.onclick = ()=>inspect(t);
      feed.append(row);
    }
    if (!tasks.length) feed.append(node('p','No activity yet.','empty'));
  }
  const metrics = $('.metrics');
  metrics.replaceChildren();
  for (const [text,n] of [['Tasks',tasks.length],['In progress',tasks.filter(t=>t.lane==='running').length],
    ['Needs attention',tasks.filter(t=>t.lane==='blocked').length],['Accepted',tasks.filter(t=>t.lane==='done').length]]) {
    const item = node('div');
    item.append(node('small',text),node('strong',n));
    metrics.append(item);
  }
  const grid = $('#grid');
  grid.replaceChildren();
  const recent = events.slice(-120);
  $('#range').textContent = `${recent.length} of ${events.length} checkpoints · grouped by task`;
  for (const {t,event} of recent) {
    const cell = node('i',null,`mark ${event.kind === 'x' ? 'ok' : ['!','?'].includes(event.kind) ? 'error' : 'work'}`);
    cell.title = `${ticketLabel(t)} · ${labels[event.kind]} · ${t.title}`;
    grid.append(cell);
  }
  for (let i=recent.length;i<120;i++) grid.append(node('i',null,'mark'));
  const plot = $('#plot');
  const total = events.filter(e=>e.event.kind==='x').length;
  let count = 0;
  const points = events.map(({event},i)=>{
    if (event.kind==='x') count++;
    return `${(i+1)*320/events.length},${73-count*68/Math.max(1,total)}`;
  });
  const line = document.createElementNS('http://www.w3.org/2000/svg','polyline');
  line.setAttribute('points',`0,73 ${points.join(' ')}`);
  plot.replaceChildren(line);
  if (view==='analytics' && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const length = line.getTotalLength();
    line.animate([{strokeDasharray:`${length} ${length}`,strokeDashoffset:length*.18},
      {strokeDasharray:`${length} ${length}`,strokeDashoffset:0}],{duration:500,easing:'ease-out'});
    for (const mark of [...grid.children].slice(Math.max(0,recent.length-3),recent.length)) {
      mark.animate([{opacity:.3,transform:'scale(.7)'},{opacity:1,transform:'none'}],{duration:450});
    }
  }
  if (!replaying) $('#caption').textContent = `${total} step confirmations · latest attempt per task`;
}

let replayTimer, original, replaying = false, replayPaused = false, replaySpeed = 1;
const flightDuration = 1040;
function revealPickup(root,key) {
  const pickup = [...root.querySelectorAll('.card')].find(el=>el.dataset.key===key);
  if (!pickup || reducedMotion.matches) return false;
  const list = pickup.parentNode;
  const from = root.scrollLeft, top = list.scrollTop;
  followLane(list.closest('.lane'));
  const rect = pickup.getBoundingClientRect(), bounds = list.getBoundingClientRect();
  if (rect.top<bounds.top || rect.bottom>bounds.bottom) list.scrollTop+=rect.top-bounds.top;
  return Math.abs(from-root.scrollLeft)>1 || Math.abs(top-list.scrollTop)>1;
}

function changeSpeed() {
  replaySpeed = replaySpeed%3+1;
  if (replaying) {
    replayTimer?.updatePlaybackRate(replaySpeed);
    for (const el of document.querySelectorAll('.flight,.carry,.grip,.card,.lane')) {
      for (const animation of el.getAnimations()) {
        if (animation.boardMotion) animation.updatePlaybackRate(replaySpeed);
      }
    }
  }
  $('#speed').textContent = `${replaySpeed}×`;
  $('#speed').setAttribute('aria-label',`Replay speed ${replaySpeed}×. Change to ${replaySpeed%3+1}×`);
  document.body.classList.toggle('fast',replaying && replaySpeed>1);
}
function stopReplay(restoreView=true) {
  if (!replaying) return;
  replayTimer?.cancel();
  replayTimer = null;
  state = original;
  replaying = false;
  document.body.classList.remove('replaying');
  replayPaused = false;
  pauseLabel();
  $('#replay').textContent = '▶ Replay work';
  $('#replay').title = 'Replay work';
  document.body.classList.remove('fast');
  if (!restoreView) return;
  sync(paused ? 'Paused' : 'Connecting…');
  render();
  if (dialog.open) detail();
  refresh();
}
function replay() {
  if (replaying) return stopReplay();
  original = state;
  // Keep the animation legible for large projects; play the latest eight.
  const tasks = state.tasks.filter(t=>t.events.length).slice(0,8).reverse();
  if (!tasks.length) return;
  replaying = true;
  document.body.classList.add('replaying');
  pauseLabel();
  document.body.classList.toggle('fast',replaySpeed>1);
  $('#search').value = '';
  $('#replay').textContent = '■ End replay';
  $('#replay').title = 'End replay';
  sync('Replay');
  // Stagger starts, so a second card can move into Intent while a worker
  // is in Build. The real task snapshot is restored after the last arrival.
  const timeline = new Map();
  // A scrolling board can follow only one handoff at a time.
  const narrow = $('#content').scrollWidth > $('#content').clientWidth;
  tasks.forEach((t,i) => {
    const midpoint = Math.max(1, Math.ceil(t.events.length / 2));
    function schedule(offset,lane,end=t.events.length,phase='reported') {
      const tick = i*(narrow?6:2)+offset;
      if (!timeline.has(tick)) timeline.set(tick,[]);
      timeline.get(tick).push({t,lane,end,phase});
    }
    if (t.lane==='planned') return schedule(0,'planned');
    schedule(0,'planned',0,'intent');
    schedule(1,'running',midpoint,'active');
    if (t.lane==='done') schedule(3,'review');
    schedule(t.lane==='done'?5:3,t.lane);
  });
  const frames = [...timeline.entries()].sort(([a],[b])=>a-b).map(([,batch])=>batch);
  const queued = t=>({...t,lane:'planned',done:0,issue:'',events:[],step:t.goal,report:'',status:'planned',brief:{},images:[]});
  state = {...original,tasks:tasks.map(t=>({...queued(t),lane:'blocked',step:t.why}))};
  render();
  $('#caption').textContent = 'Replay · Signal · Illustrative workflow';
  followLane($('.lane.blocked'));
  let index = 0;
  // Keep the dwell on the same browser timeline as the moving ticket.
  function scheduleFrame(duration) {
    const clock = $('#caption').animate([],duration);
    replayTimer = clock;
    clock.playbackRate = replaySpeed;
    clock.onfinish = ()=>{ if (clock===replayTimer) advance(); };
  }
  function advance() {
    if (dialog.open || replayPaused || $('.actions') || $('.flight') || document.hidden) {
      scheduleFrame(150);
      if (replayPaused) replayTimer.pause();
      return;
    }
    if (index === frames.length) return stopReplay();
    const root = $('#content');
    if (root.scrollWidth>root.clientWidth) {
      // A resize can turn a desktop batch into several separate journeys.
      if (frames[index].length>1) frames.splice(index,1,...frames[index].map(entry=>[entry]));
      if (revealPickup(root,frames[index][0].t.key)) return scheduleFrame(340);
    }
    const batch = frames[index++];
    for (const {t,lane,end,phase} of batch) {
      const events = t.events.slice(0,end);
      let next = {...t,lane};
      if (phase==='intent') next = queued(t);
      if (phase==='active') {
        const step = events.at(-1)?.text.replace(/^(?:[SE]\d+ )?\d{4}-\d\d-\d\dT\S+\s*—\s*/,'') || '';
        const checks = new Set(events.filter(e=>e.kind==='x').map(e=>e.text.split(' ')[0]));
        next = {...queued(t),lane,events,step,status:'running',done:Math.min(t.total,checks.size)};
      }
      state.tasks = [next,...state.tasks.filter(row=>row.key!==t.key)];
    }
    render(true);
    const {t,lane} = batch.at(-1);
    const stage = stages.find(([key])=>key===lane)[1];
    $('#caption').textContent = `Replay · ${tasks.indexOf(t)+1}/${tasks.length} · ${stage} · ${t.title}`;
    scheduleFrame(index === frames.length ? 2100 : 1320);
  }
  scheduleFrame(650);
}
