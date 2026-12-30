'use strict';
const path = require('node:path');
const {homedir} = require('node:os');

const database = path.join(process.env.XDG_DATA_HOME || path.join(homedir(), '.local/share'), 'opencode', 'opencode.db');
const cache = new Map();

// Session totals can include usage without an itemized message. Keep both
// measures independent. Never select prompts, session IDs or credentials.
function usage(db, directory, memo = new Map()) {
  const summary = db.prepare(`
    SELECT count(*) AS sessions, sum(cost) AS total, sum(tokens_input) AS input,
           sum(tokens_output) AS output, max(time_updated) AS updated
    FROM session_v2 WHERE directory = ?
  `).get(directory);
  if (!summary.sessions) return null;
  const version = JSON.stringify(summary);
  const previous = memo.get(directory);
  if (previous?.version === version) return previous.value;

  // Forks inherit their parent's messages with the original timestamps.
  const rows = db.prepare(`
    SELECT m.type AS kind, json_extract(m.data,'$.model.id') AS model,
           json_extract(m.data,'$.model.providerID') AS provider,
           CASE WHEN json_type(m.data,'$.cost') IN ('integer','real')
                THEN json_extract(m.data,'$.cost') END AS cost,
           coalesce(json_extract(m.data,'$.time.completed'),m.time_updated) AS at
    FROM session_v2 s CROSS JOIN session_message m ON m.session_id = s.id
    WHERE s.directory = ? AND (s.fork_session_id IS NULL OR m.time_created >= s.time_created)
      AND m.type IN ('assistant','compaction')
      AND json_extract(m.data,'$.error') IS NULL
      AND ((m.type = 'assistant' AND json_extract(m.data,'$.time.completed') IS NOT NULL)
        OR (m.type = 'compaction' AND json_extract(m.data,'$.status') = 'completed'))
    ORDER BY at DESC, m.id DESC
  `).all(directory);
  const models = new Map();
  for (const {model,provider,cost} of rows) {
    const key = JSON.stringify([provider,model]);
    if (!models.has(key)) models.set(key,{model,provider,calls:0,priced:0,cost:0});
    const group = models.get(key);
    group.calls++;
    if (Number.isFinite(cost)) {
      group.priced++;
      group.cost += cost;
    }
  }
  const value = {
    total:summary.total, calls:rows.length, recent:rows.slice(0,8),
    models:[...models.values()].sort((a,b)=>b.cost-a.cost || b.calls-a.calls)
  };
  memo.set(directory,{version,value});
  return value;
}

// Avoid decoding every project's message history on the global board.
function totals(db, directories) {
  if (!directories.length) return null;
  const row = db.prepare(`
    SELECT sum(cost) AS total, count(DISTINCT directory) AS projects, count(*) AS sessions
    FROM session_v2 WHERE directory IN (${directories.map(()=>'?').join(',')})
  `).get(...directories);
  return row.sessions ? {...row} : null;
}

function projectUsage(directory) {
  let db;
  try {
    const {DatabaseSync} = require('node:sqlite');
    db = new DatabaseSync(database,{readOnly:true});
    db.exec('BEGIN');
    return Array.isArray(directory) ? totals(db,directory) : usage(db,directory,cache);
  } catch {
    // A missing, busy or incompatible database must not block task access.
    return null;
  } finally {
    db?.close();
  }
}

module.exports = {projectUsage,usage,totals};
