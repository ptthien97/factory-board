'use strict';
const {record} = require('./task.cjs');
const {board,allProjects} = require('./tools/board/server.cjs');

// No access to the live snapshot, database, filesystem records or attachments.
function demo() {
  const now = Date.now();
  const examples = [
    ['build','Codex','Draw a live route preview','Smoothing the bends'],
    ['signal','Claude Code','Two pins at the same stop','Check duplicate arrivals'],
    ['verify','Gemini CLI','Restore the last search','Try a fresh tab'],
    ['intent','Cursor','Save trips for offline use','Keep maps under 5 MB'],
    ['merge','OpenCode','Add a night palette','Contrast checked'],
    ['build','Copilot','Show the next departure','Connecting the timer'],
    ['verify','Claude Code','Label the map controls','Check keyboard order'],
    ['merge','Codex','Keep favorites in sync','Two devices verified'],
    ['signal','Cursor','Clock drifts after sleep','Reproduce on wake'],
    ['intent','Gemini CLI','Group stops by line','Sort by arrival time'],
    ['merge','Copilot','Export a route as text','Round trip passed'],
    ['build','OpenCode','Animate station markers','Testing reduced motion'],
    ['intent','Codex','Add a walking shortcut','Limit to ten minutes'],
    ['verify','Cursor','Measure transfer times','Check midnight routes'],
    ['signal','OpenCode','Missing transfer alerts','Check muted routes']
  ];
  const list = ['metro','wayfinder'].map((name,i)=>{
    const tasks = examples.flatMap(([stage,agent,title,note],n)=>n%2===i
      ? [record({project:name,id:`MAP-${101+n}`,stage,agent,title,note,
        evidence:['merge','verify'].includes(stage)?note:''},now-(n+1)*60000)] : []);
    return {summary:{id:i?'b':'a',name,state:'running',count:tasks.length,updated:tasks[0].updated},tasks};
  });
  const global = allProjects(list,null);
  return (id,image)=>{
    if (image) return null;
    if (!id || id==='all') return global;
    if (id==='archive') return {...global,project:id,tasks:[]};
    const row = list.find(p=>p.summary.id===id);
    return row ? {...global,project:id,tasks:row.tasks} : null;
  };
}
if (require.main===module) {
  board(demo()).listen(4198,'127.0.0.1',()=>console.log('Demo only: http://127.0.0.1:4198/'));
}
module.exports = {demo};
