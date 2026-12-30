'use strict';

// Drafts are tab-local. They never enter state.tasks, the replay, or Jev's inputs.
const drafts = new Map();
// Hold the editor while replay, another view or another project owns the board.
const composers = new Map();
const urgentFirst = new Set();
let toastTimer;
function notify(message) {
  clearTimeout(toastTimer);
  const toast = $('#toast');
  toast.textContent = message;
  toast.hidden = false;
  toastTimer = setTimeout(()=>toast.hidden=true,2400);
}

function control(label, text, className) {
  const el = node('button',text,className);
  el.title = label;
  el.setAttribute('aria-label',label);
  el.type = 'button';
  return el;
}

function localDrafts() {
  if (!drafts.has(project)) drafts.set(project,[]);
  return drafts.get(project);
}

function compose(editing) {
  const list = $('.lane.blocked .tickets');
  if (!list || replaying) return;
  const owner = project;
  const form = node('form',null,'compose');
  form.editing = editing;
  function dismiss() {
    composers.delete(owner);
    form.remove();
    $('.add-ticket')?.setAttribute('aria-expanded','false');
  }
  const input = node('input');
  input.setAttribute('aria-label','Ticket title');
  input.placeholder = 'What needs doing?';
  input.maxLength = 180;
  input.value = editing?.title || '';
  const type = node('select');
  type.setAttribute('aria-label','Ticket type');
  for (const label of ['Feature','Bug','Infra']) type.append(new Option(label,label));
  type.value = editing?.type || 'Feature';
  const urgent = control('Urgent','!','urgent-toggle');
  urgent.setAttribute('aria-pressed',String(!!editing?.urgent));
  urgent.onclick = ()=>urgent.setAttribute('aria-pressed',String(urgent.getAttribute('aria-pressed')!=='true'));
  const submit = node('button',editing ? 'Save' : 'Add draft','submit');
  input.oninput = ()=>submit.disabled=!input.value.trim();
  input.oninput();
  const cancel = control('Cancel draft','×','dismiss');
  cancel.onclick = ()=>{
    dismiss();
    $('.add-ticket')?.focus();
  };
  form.onkeydown = event=>{
    if (event.key==='Escape') cancel.click();
  };
  form.onsubmit = event=>{
    event.preventDefault();
    if (!input.value.trim()) return;
    const data = {title:input.value.trim(),type:type.value,urgent:urgent.getAttribute('aria-pressed')==='true'};
    if (editing) Object.assign(editing,data);
    else localDrafts().unshift(data);
    dismiss();
    $('#search').value='';
    render();
    $('.draft button')?.focus({preventScroll:true});
  };
  form.append(input,cancel,type,urgent,submit,node('small','Draft only · cleared on reload'));
  $('.compose')?.remove();
  composers.set(owner,form);
  list.prepend(form);
  list.scrollTop = 0;
  $('.add-ticket').setAttribute('aria-expanded','true');
  input.focus();
}

function draftCard(draft) {
  const row = node('div',null,'draft');
  const edit = control(`Edit draft: ${draft.title}`,'','edit');
  edit.append(node('small',`${draft.urgent?'Urgent · ':''}Draft · ${draft.type}`),node('strong',draft.title));
  edit.onclick = ()=>compose(draft);
  const remove = control('Remove draft','×','dismiss');
  remove.onclick = ()=>{
    const rows = localDrafts();
    if (composers.get(project)?.editing===draft) composers.delete(project);
    rows.splice(rows.indexOf(draft),1);
    render();
    $('.add-ticket')?.focus();
  };
  row.append(edit,remove);
  return row;
}

function closeActions(restore=false) {
  const menu = $('.actions');
  if (!menu) return;
  const trigger = menu.previousElementSibling;
  trigger.setAttribute('aria-expanded','false');
  menu.remove();
  if (restore) trigger.focus();
  if (!paused && !replaying) {
    sync('Updating…');
    refresh();
  }
}

function stageHeader(lane,title,description,items,notes) {
  const bar = node('div',null,'stage-bar');
  const heading = node('h2',title);
  heading.title = description;
  heading.append(node('span',items.length));
  heading.setAttribute('aria-label',`${title}: ${description} · ${items.length}`);
  bar.append(heading);
  if (lane==='blocked' && !replaying && project && project!=='all') {
    const add = control('New ticket','+','add-ticket');
    add.setAttribute('aria-expanded','false');
    add.onclick = ()=>$('.compose') ? $('.compose .dismiss').click() : compose();
    bar.append(add);
  }
  const more = control(`${title} actions`,'•••','more');
  more.setAttribute('aria-expanded','false');
  more.onclick = ()=>{
    if (more.nextElementSibling) return closeActions(true);
    closeActions();
    const menu = node('div',null,'actions');
    more.setAttribute('aria-expanded','true');
    if (lane==='blocked' && !replaying) {
      const sort = node('button',urgentFirst.has(project)?'Restore task order':'Put urgent tickets first');
      sort.onclick = ()=>{
        closeActions();
        if (urgentFirst.has(project)) urgentFirst.delete(project);
        else urgentFirst.add(project);
        render(true);
        $('.blocked .more').focus();
      };
      menu.append(sort);
    }
    const copy = node('button','Copy list as Markdown');
    copy.onclick = async()=>{
      const lines = [
        `## ${title}${replaying?' (replay)':''}`,
        ...notes.map(d=>`- [ ] Draft · ${d.type}: ${d.title}`),
        ...items.map(t=>`- [${t.lane==='done'?'x':' '}] ${ticketLabel(t)} · ${t.title} (${t.agent})`)
      ];
      closeActions(true);
      try {
        await navigator.clipboard.writeText(lines.join('\n'));
        notify(`${title} copied as Markdown`);
      } catch { notify('Clipboard unavailable. Allow clipboard access to copy.'); }
    };
    menu.append(copy);
    bar.append(menu);
    if (!paused && !replaying) sync('Paused · menu open');
    menu.firstChild.focus();
  };
  bar.append(more);
  return bar;
}

function changeTheme() {
  const root = document.documentElement;
  const button = $('#theme');
  const apply = ()=>{
    const light = root.classList.toggle('light');
    button.title = `Switch to the ${light?'dark':'light'} theme`;
    button.setAttribute('aria-label',button.title);
  };
  if (!document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) return apply();
  const box = button.getBoundingClientRect();
  root.style.setProperty('--theme-x',`${box.left+box.width/2}px`);
  root.style.setProperty('--theme-y',`${box.top+box.height/2}px`);
  document.startViewTransition(apply);
}

const projectPicker = {
  options: [],
  update({projects,project,archiveCount=0}) {
    const counts = projects.reduce((sum,p)=>sum+p.count,0);
    const states = {...lanes,question:'Awaiting answer'};
    this.options = [
      {id:'all',name:'All projects',count:counts,info:'Updated in the last 14 days'},
      ...projects.map(p=>({
        ...p,
        name:projects.some(q=>q.name===p.name && q.id!==p.id) ? `${p.name} · ${p.id.slice(0,5)}` : p.name,
        info:[states[p.state],p.updated && age(p.updated)].filter(Boolean).join(' · ')
      })),
      {id:'archive',name:'Archive',count:archiveCount,info:'Accepted over 7 days ago'}
    ];
    this.select(project);
    if (!$('#project-menu').inert) this.filter(this.active?.dataset.id);
  },
  select(id) {
    const button = $('#project');
    const item = this.options.find(p=>p.id===id);
    button.value = id;
    button.disabled = !this.options.length;
    $('#project span').textContent = item?.name || 'Loading…';
    button.title = item ? `Switch project · ${item.name} · ${item.count} tasks` : 'Switch project';
    button.setAttribute('aria-label',button.title);
  },
  highlight(row,scroll=true) {
    this.active?.classList.remove('highlight');
    this.active = row;
    if (!row) return $('#project-search').removeAttribute('aria-activedescendant');
    row.classList.add('highlight');
    $('#project-search').setAttribute('aria-activedescendant',row.id);
    if (scroll) row.scrollIntoView({block:'nearest'});
  },
  filter(preferred) {
    const query = $('#project-search').value.trim().toLowerCase();
    const rows = this.options.filter(p=>p.name.toLowerCase().includes(query)).map(p=>{
      const row = node('div',null,p.id==='archive'?'archive-row':'');
      row.id = `option-${p.id}`;
      row.dataset.id = p.id;
      row.setAttribute('role','option');
      row.setAttribute('aria-selected',String(p.id===$('#project').value));
      const text = node('span',p.name);
      text.append(node('small',p.info));
      row.append(text,node('small',`${p.count} ${p.count===1?'task':'tasks'}`));
      row.onpointermove = e=>{ if (e.pointerType==='mouse' && this.active!==row) this.highlight(row,false); };
      row.onclick = ()=>this.choose(p.id);
      return row;
    });
    $('#project-list').replaceChildren(...rows);
    $('#project-empty').hidden = !!rows.length;
    this.highlight(rows.find(row=>row.dataset.id===preferred) || rows[0]);
  },
  open() {
    $('#project-menu').inert = false;
    $('#project').setAttribute('aria-expanded','true');
    const input = $('#project-search');
    input.setAttribute('aria-expanded','true');
    input.value = '';
    this.filter($('#project').value);
    input.focus({preventScroll:true});
  },
  close(restore=false) {
    if ($('#project-menu').inert) return;
    $('#project-menu').inert = true;
    $('#project').setAttribute('aria-expanded','false');
    $('#project-search').setAttribute('aria-expanded','false');
    if (restore) $('#project').focus({preventScroll:true});
  },
  choose(id) {
    this.close(true);
    if (id!==project) location.hash=id;
  },
  wire() {
    $('#project').onclick = ()=>$('#project-menu').inert ? this.open() : this.close(true);
    $('#project').onkeydown = event=>{
      if (event.key==='ArrowDown') { event.preventDefault(); this.open(); }
    };
    $('#project-search').oninput = ()=>this.filter();
    $('#project-search').onkeydown = event=>{
      if (event.isComposing) return;
      if (event.key==='Tab') return this.close(true);
      if (!['Enter','ArrowDown','ArrowUp','Escape'].includes(event.key)) return;
      event.preventDefault();
      if (event.key==='Escape') return this.close(true);
      if (!this.active) return;
      if (event.key==='Enter') return this.choose(this.active.dataset.id);
      const next = event.key==='ArrowDown' ? this.active.nextElementSibling : this.active.previousElementSibling;
      if (next) this.highlight(next);
    };
    // An outside click dismisses the picker without activating the card beneath it.
    const outside = e=>!$('#project-menu').inert && !e.target.closest('.switcher');
    document.addEventListener('pointerdown',e=>{ if (outside(e)) e.preventDefault(); },true);
    document.addEventListener('click',e=>{
      if (!outside(e)) return;
      e.preventDefault();
      e.stopPropagation();
      this.close(true);
    },true);
    document.addEventListener('focusin',e=>{ if (!e.target.closest('.switcher')) this.close(); });
  }
};

function wireControls() {
  projectPicker.wire();
  $('#theme').onclick = changeTheme;
  document.addEventListener('pointerdown',event=>{
    if (!event.target.closest('.actions,.more')) closeActions();
  });
  document.addEventListener('keydown',event=>{
    if (event.key==='Escape') closeActions(true);
    if (dialog.open || !(event.ctrlKey||event.metaKey) || event.key.toLowerCase()!=='k') return;
    event.preventDefault();
    landAll();
    document.body.classList.remove('compact');
    if (matchMedia('(max-width:1000px)').matches) document.body.classList.add('crew-open');
    sidebarLabel();
    $('#crew-search').focus();
  });
}
