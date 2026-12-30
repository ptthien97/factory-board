const plugin = require('@opencode/plugin');
const ui = require('@opencode/ui');

module.exports = plugin.defineWindow(ctx => {
  const sessions = ctx.GetService('Sessions');
  const layout = ctx.GetService('Layout');
  const browser = ctx.GetService('Contracts').Use('browser');
  const localProject = session => session?.serverId === 'local' && !!session.directory;
  const scopes = [{id:'session',label:'Session'},{id:'folder',label:'Folder'},{id:'project',label:'Project'}];
  const selections = new Map();
  const changed = ctx.CreateSignal();
  function selection(parent) {
    changed.Version();
    const saved = selections.get(parent.id);
    if (saved && saved.directory===parent.directory && saved.projectId===parent.projectId) return saved;
    return {directory:parent.directory,projectId:parent.projectId,scope:'session',limit:10};
  }
  function agents(parent,scope) {
    const project = scope==='project';
    const list = sessions.List(project ? {server:'local'} : {server:'local',directory:parent.directory});
    return [parent,...list.filter(s=>{
      if (!localProject(s) || s.id===parent.id) return false;
      if (project) return s.projectId===parent.projectId;
      return s.directory===parent.directory && (scope==='folder' || s.parentId===parent.id);
    })];
  }
  const status = s => s.status || (s.busy ? 'busy' : 'idle');
  function open() {
    const session = sessions.Routed();
    const pane = browser.Get();
    if (!localProject(session) || !pane?.canOpen(session.id)) return false;
    pane.open(session.id, 'http://127.0.0.1:4197/#all');
  }
  ctx.AddCommand({
    id: 'board', title: 'Factory Board · Tasks across all projects', requiresSession: true,
    slash: {name: 'factory-board'}, enabled: () => localProject(sessions.Routed()),
    run: open,
  });
  ctx.AddSlot({
    id:'activity', at:'session.header',
    render:(_,props)=>{
      if (!props.sessionId || (props.server && props.server!=='local')) return null;
      const parent = sessions.Get(props.sessionId,props.server);
      if (!localProject(parent)) return null;
      const {scope} = selection(parent);
      const label = scopes.find(item=>item.id===scope).label;
      const rows = agents(parent,scope);
      const busy = rows.filter(s=>status(s)==='busy').length;
      const waiting = rows.filter(s=>!['busy','idle'].includes(status(s))).length;
      const summary = `${busy} working` + (waiting ? ` · ${waiting} need${waiting===1?'s':''} attention` : '');
      return ui.button({
        text:props.compact ? `${label} ${busy}/${rows.length}${waiting?' !':''}` : `${label} · ${summary}`,
        help:`Open Factory agents · ${label} · ${rows.length} total · ${summary}`,
        onPress:()=>layout.OpenPanel('agents',{sessionId:parent.id}),
      });
    },
  });
  ctx.AddPanel({
    id: 'agents', title: 'Factory', description: 'Agents by session, folder or project',
    enabled: id => localProject(sessions.Get(id)),
    onClose:({sessionId})=>{ selections.delete(sessionId); changed.Fire(); },
    render: (_, props) => {
      const parent = sessions.Get(props.sessionId);
      if (!localProject(parent)) return null;
      const current = selection(parent);
      const {scope,limit} = current;
      const items = parent.projectId && parent.projectId!=='global' ? scopes : scopes.slice(0,2);
      function change(scope,limit) {
        selections.set(parent.id,{...current,scope,limit});
        changed.Fire();
      }
      const cards = agents(parent,scope);
      const folders = scope==='project' ? new Set(cards.map(s=>s.directory)).size : 1;
      const context = scope==='session' ? 'This session and its direct subagents in this folder'
        : scope==='folder' ? parent.directory
        : `Current project · ${folders} folder${folders===1?'':'s'}`;
      const groups = [
        {label:'Working',states:['busy']},
        {label:'Needs attention',states:['waiting-question','waiting-permission','error']},
        {label:'Idle',states:['idle']},
      ];
      const nodes = [];
      for (const {label,states} of groups) {
        const rows = cards.filter(s => states.includes(status(s)));
        if (!rows.length) continue;
        rows.sort((a,b)=>a===parent?-1:b===parent?1:(b.updated||0)-(a.updated||0));
        const idle = states[0]==='idle';
        nodes.push(ui.text(`${label} · ${rows.length}`,{color:idle?'text-weak':'text-strong',weight:'semibold',mt:12}));
        const visible = idle ? rows.slice(0,limit) : rows;
        for (const s of visible) {
          const details = [s.agent,s.modelId || s.usageModelId,scope==='project' && s.directory];
          if (states.length>1) details.unshift(status(s).replaceAll('-',' '));
          nodes.push(ui.col({key:s.id,py:8,gap:4},[
            ui.text(s===parent ? 'This session' : s.title || 'Untitled session', {weight:'semibold',wrap:true}),
            details.some(Boolean) && ui.text(details.filter(Boolean).join(' · '),{size:12,wrap:true,color:'text-weak'}),
          ]));
        }
        if (visible.length<rows.length) nodes.push(ui.button({
          text:`Show more idle (${rows.length-limit} left)`,onPress:()=>change(scope,limit+20),
        }));
      }
      return ui.col({grow:1,pad:16,gap:8},[
        ui.segmented({label:'Agent scope',showLabels:true,items,value:scope,onChange:({value})=>{
          if (items.some(item=>item.id===value)) change(value,10);
        }}),
        ui.text(context,{size:12,wrap:true,color:'text-weak'}),
        ui.col({key:scope,grow:1,scrollY:true,gap:4},nodes),
        ui.button({text:'Task board · All projects',variant:'outline',onPress:open}),
      ]);
    },
  });
});
