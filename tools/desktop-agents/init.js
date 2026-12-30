const plugin = require('@opencode/plugin');
const ui = require('@opencode/ui');

module.exports = plugin.defineWindow(ctx => {
  const sessions = ctx.GetService('Sessions');
  const browser = ctx.GetService('Contracts').Use('browser');
  const localProject = session => session?.serverId === 'local' && !!session.directory;
  const family = parent => [parent,...sessions.List({server:'local',directory:parent.directory})
    .filter(s=>s.parentId===parent.id).sort((a,b)=>(b.updated||0)-(a.updated||0))];
  const status = s => s.status || (s.busy ? 'busy' : 'idle');
  function open() {
    const session = sessions.Routed();
    const pane = browser.Get();
    if (!localProject(session) || !pane?.canOpen(session.id)) return false;
    pane.open(session.id, 'http://127.0.0.1:4197/#all');
  }
  ctx.AddCommand({
    id: 'board', title: 'Factory Board · All project tasks', requiresSession: true,
    slash: {name: 'factory-board'}, enabled: () => localProject(sessions.Routed()),
    run: open,
  });
  ctx.AddSlot({
    id:'activity', at:'session.header',
    render:(_,props)=>{
      const parent = sessions.Get(props.sessionId);
      if (!localProject(parent)) return null;
      const rows = family(parent);
      const busy = rows.filter(s=>status(s)==='busy').length;
      const waiting = rows.filter(s=>!['busy','idle'].includes(status(s))).length;
      const text = [busy && `${busy} working`,waiting && `${waiting} need attention`].filter(Boolean).join(' · ');
      return ui.button({text:props.compact ? `Agents ${busy}/${rows.length}` : `Factory · ${text || 'Idle'}`,onPress:open});
    },
  });
  ctx.AddPanel({
    id: 'agents', title: 'Factory', description: 'All project tasks and current session agents',
    enabled: id => localProject(sessions.Get(id)),
    render: (_, props) => {
      const parent = sessions.Get(props.sessionId);
      if (!localProject(parent)) return null;
      const cards = family(parent);
      const groups = [
        ['Working', 'text-strong', ['busy']],
        ['Needs attention', 'text-strong', ['waiting-question','waiting-permission','error']],
        ['Idle', 'text-weak', ['idle']],
      ];
      const nodes = [
        ui.button({text:'All project tasks', onPress:open}),
        ui.text('Signal → Intent → Build → Verify → Merge',{size:12,wrap:true}),
        ui.text('Write → Run → Observe → Fix',{size:12,wrap:true,color:'text-weak'}),
        ui.text('Current session',{weight:'semibold',mt:12}),
      ];
      for (const [label, color, states] of groups) {
        const rows = cards.filter(s => states.includes(status(s)));
        if (!rows.length) continue;
        nodes.push(ui.text(`${label} · ${rows.length}`,{color,weight:'semibold',mt:12}));
        for (const s of rows) {
          nodes.push(ui.col({key:s.id,py:8,gap:4},[
            ui.text(s.id === parent.id ? 'This session' : s.title, {weight:'semibold',wrap:true}),
            ui.text([s.agent,s.modelId || s.usageModelId].filter(Boolean).join(' · '),{size:12,wrap:true,color:'text-weak'}),
            ui.text(status(s).replaceAll('-',' '),{size:12,color}),
          ]));
        }
      }
      return ui.col({grow:1,scrollY:true,pad:16,gap:8},nodes);
    },
  });
});
