# Factory Board

One local board for coding agents. Have one agent plan a ticket, another implement it, and a third report checks using the same project and ticket ID. A little robot carries the ticket between columns.

![A robot carries a fictional transit ticket from Build through Verify to Merge as the board switches from light to dark mode](assets/replay.gif)

[Static screenshot](assets/demo.png) · [Launch post on X](https://x.com/ThanhThinPhm2/status/2138173033890316545) · [Factory Notes: Inside the AI software factory](https://factory-notes.vercel.app/inside-the-factory.html)

## Try it with fictional data

Use Node.js 24 or later.

```sh
git clone https://github.com/ptthien97/factory-board.git
cd factory-board
npm ci
npm run demo
```

Open [the isolated demo](http://127.0.0.1:4198/) and select **Replay work**. The demo uses in-memory examples only. Replay illustrates progression at 1×, 2× or 3×. It does not reconstruct the timing of actual work.

## Report a real task

Run `npm start` and open [the board](http://127.0.0.1:4197/). In a second terminal, from this checkout:

```sh
echo '{"project":"maps","id":"T-1","agent":"Codex","stage":"build","title":"Draw a route","note":"Checking the bend radius"}' | node task.cjs
```

The CLI reads a single JSON object on stdin. Each update replaces the previous snapshot for that `project` and `id`. Project and ticket identifiers use 1–64 ASCII letters, digits, dots, underscores or hyphens, starting with a letter or digit. Other fields are single lines up to 240 characters. `evidence` is optional except at `merge`.

1. `signal` — record a problem or a question.
2. `intent` — describe the planned outcome.
3. `build` — record work in progress.
4. `verify` — report a result for review.
5. `merge` — record explicit acceptance with `evidence`. This never performs a Git merge.

## Connect a harness

The shared interface is one MCP tool, `report_task`, with the same fields as the CLI. Updates are explicit. This server does not monitor terminal sessions or install hooks. Merge the appropriate entry into your config, replacing `/absolute/path/factory-board` with your checkout. Use an absolute Node path if the client has a different PATH.

**Claude Code** (`.mcp.json`), **Cursor** (`.cursor/mcp.json`), **Gemini CLI** (`~/.gemini/settings.json`) and **GitHub Copilot** (`~/.copilot/mcp-config.json`):

```json
{
  "mcpServers": {
    "factory-board": {
      "command": "node",
      "args": ["/absolute/path/factory-board/mcp.cjs"]
    }
  }
}
```

**Codex** (`~/.codex/config.toml`):

```toml
[mcp_servers.factory-board]
command = "node"
args = ["/absolute/path/factory-board/mcp.cjs"]
```

**OpenCode V2** (`opencode.json`):

```json
{
  "mcp": {
    "servers": {
      "factory-board": {
        "type": "local",
        "command": ["node", "/absolute/path/factory-board/mcp.cjs"]
      }
    }
  }
}
```

For other local stdio MCP clients use the same command and argument. For shell-only clients pipe JSON to `node /absolute/path/factory-board/task.cjs`. Run the board and clients on the same machine and user account. To verify the connection, ask the client:

> Use report_task to create project maps, ticket T-1, stage intent, title Draw a route, note Agree on the line width. Use your agent name. Reuse this ID for updates. Stop at verify until I accept the result.

The board refreshes every three seconds. Opening a lane menu pauses live updates until you close it. Search projects beside **Agents** or press `/` to filter tickets, including their visible notes. The picker shows projects active in the last 14 days. **Archive** includes accepted tickets last updated over seven days ago. These are display filters; they leave stored files intact.

On narrow screens, replay follows one handoff at a time. Drafts and unfinished edits stay in this tab across replays and project switches. Reloading clears them. A `verify` report requests review; it does not count as a confirmed step.

## Privacy and optional local data

By default, the server reads only the shared records in `~/.factory-board`. Set `FACTORY_BOARD_HOME` on both the server and clients to change that location. Use short summaries. Keep secrets and private logs out of reports and review copied prompts before sending them to a model. The board binds to loopback without authentication. Other processes on this machine can read it. Do not forward its port.

`FACTORY_BOARD_OPENCODE=1 npm start` additionally reads trusted local `oc-task` ledgers, optional project screenshots and OpenCode V2 session cost estimates. Git changes and these estimates are only available for those imported projects. The shared MCP interface works independently of the optional OpenCode Desktop plugin in `tools/desktop-agents`.

Click the scope in the session header to open **Factory**. **Session** starts with the current session and its direct subagents in the same folder. **Folder** includes other local sessions in that exact directory. **Project** includes local sessions with the same OpenCode project ID across folders, when available. The header counts follow the selected scope. **Task board · All projects** and `/factory-board` open the separate task board on port 4197.

The importer uses `OC_TASK_HOME` when set, otherwise `~/.local/share/opencode/tasks`. A new brief revision retires the previous attempt’s reports, confirmations and screenshots. Failed and stopped tasks appear in **Signal**.

## Tests

```sh
npx playwright install chromium webkit
npm test
```

Tests exercise an MCP client over stdio, CLI updates, project separation, archive boundaries, replay and both browser engines. Individual editor configurations are examples.

## Credits

Board inspiration: [Software Factory by Dobroslav Radosavljevič](https://software-factory.dobroslav-radosavljevic.workers.dev/). The five columns and review prompts follow the [Factory Guide](https://software-factory-guide-seven.vercel.app/#workflow). The demo uses original SVG robots and fictional assignments. [Inter](assets/Inter-LICENSE.txt) is bundled under the SIL Open Font License.
