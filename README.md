# Code Protocol

A code-conductor (cc) plugin that defines **what must be true for an effort to count as done** and walks a conductor through it.

- A **protocol** is a reusable definition of done: ordered **phases** of **steps**. Each step closes only with **proof**.
- A **run** is one instance of a protocol. It snapshots the definition when it starts, so later edits never change it.
- Gating: a phase's steps are locked while an earlier phase has a step that is not settled (done or skipped). A step may depend on steps in its own phase. It can be worked on early but cannot complete before those dependencies are settled (done or skipped).
- Branching: a step or phase may carry a condition on an earlier decision; it is skipped (counts as done) when the decision picks another option.
- Seven step types: **freeform**, **checklist**, **human** sign-off, **command** check, worker **quorum**, **sub-protocol**, **decision**.
- Conductors and workers use the `code-protocol__*` MCP tools. Humans use the plugin page and the HTTP API behind it.

The plugin is standalone; it needs no other cc plugin.

## Who it is for

- **Conductors** start runs, accept or reject proof, and reopen steps.
- **Workers** submit proof, run command checks and attest to quorum steps.
- **Humans** define protocols, assign a run's conductor and sign off human steps.

## Quick start

1. Put this repo where cc discovers plugins, then run `npm install` (it also builds the UI into `frontend/dist`).
2. Rescan: Settings → Plugins → Rescan (or `POST $CONDUCTOR_URL/api/plugins/rescan`).
3. Enable **Code Protocol** (Settings → Plugins, or `POST $CONDUCTOR_URL/api/plugins/code-protocol/enable`), then start it (`POST …/plugins/code-protocol/start`, or `/restart` when it is already running).
4. New MCP tools reach a session on its next spawn or resume.
5. Open **Code Protocol** in cc's sidebar and define a protocol in the editor (the HTTP API works too: [docs/protocol.md](docs/protocol.md)). A conductor then calls `code-protocol__start_run`, or start a run from the page.

## Docs

| File | Contents |
|---|---|
| [docs/features.md](docs/features.md) | Concepts, gating and reopen rules, step types and who signs off, artifacts, conductor messages, tool usage |
| [docs/protocol.md](docs/protocol.md) | MCP tool contract, HTTP API, SSE events, definition schema, refusal codes, the cc routes and env vars used |
| [docs/architecture.md](docs/architecture.md) | Module map, data model and on-disk layout, state machine, `settle`, locking, runner and notifier lifecycles, test patterns |
| [docs/frontend.md](docs/frontend.md) | The plugin page: layout, routes, data flow, editor model, render-as-text rule, CSP and theme constraints, tests, harness |

## Stack and layout

Node ≥ 22.18, ESM, plain JavaScript backend. `express` is the only runtime dependency, and backend tests use `node:test`. The page is React 19, TypeScript, Vite and Tailwind v4 (devDependencies), tested with Vitest.

```
conductor.plugin.json   cc manifest: backend, frontend, the MCP tools with input/output schemas
server.js               wiring: env → store/cc/notifier/engine → HTTP server
src/                    engine, store, rules, cc client, views, MCP dispatch, routes (docs/architecture.md)
frontend/               the plugin page: React app built to frontend/dist (docs/frontend.md)
harness/playwright/     real-browser golden path and screenshots (npm run harness)
tests/                  node:test suite (run.mjs is the runner)
docs/                   features, protocol, architecture, frontend
```

## Run and test

- `npm test`: typecheck, the node:test suite and the Vitest suite. `npm run test:server` and `npm run test:ui` run each alone; pass file paths to run a backend subset (`node tests/run.mjs tests/gating.test.mjs`).
- `npm run dev`: Vite dev server for the page, proxying `/api` to a running `npm start`.
- `npm run harness`: builds, then drives the page in Chromium against a fake cc and writes screenshots (needs `CC_PROJECTS_ROOT` and `CC_SOURCE_DIR`, the absolute path of a code-conductor checkout: the fake cc serves its `pluginBridge.js` and `pluginTheme.css`).
- `npm start`: `node server.js`. It needs `CONDUCTOR_PLUGIN_DATA_DIR`, and cc sets it. The port is `PORT` (default 7140). The host is `127.0.0.1`.

## Key defaults

All limits live in `src/limits.js`.

| What | Constant | Value |
|---|---|---|
| Data location | `CONDUCTOR_PLUGIN_DATA_DIR` (set by cc) | `protocols/`, `runs/`, `outbox.json` under it |
| Command timeout, default / max | `COMMAND_DEFAULT_TIMEOUT_MS` / `COMMAND_MAX_TIMEOUT_MS` | 300 s / 600 s (cc's exec maximum) |
| Stored command output | `OUTPUT_TAIL_BYTES` | last 16 KiB of stdout and of stderr |
| Command output cap | `COMMAND_MAX_OUTPUT_BYTES` | 8 MiB; past it cc kills the command |
| `run_check` wait window | `CHECK_WAIT_MS` | 100 s; a later result is messaged to the conductor |
| Message retry / give-up | `NOTIFY_RETRY_MS` / `NOTIFY_MAX_ATTEMPTS` | 30 s / 20 attempts |
| Message waiting for a conductor | `NOTIFY_UNASSIGNED_TTL_MS` | 7 days, then dropped |
| HTTP body limit | `HTTP_BODY_MAX_BYTES` | 2 MiB (413 `PAYLOAD_TOO_LARGE` beyond) |
| Trail length per step | `TRAIL_MAX_ENTRIES` | 100; older entries dropped and counted |
| Stored artifact text per submission | `ARTIFACT_TEXT_TOTAL_MAX_CHARS` | 128 Ki chars (content + line snapshots) |

## Known limitations

- **Identity is advisory on MCP.** The plugin trusts the `caller` that cc forwards. cc's `/mcp` has no auth, so any local process can claim any session id.
- **Identity is advisory on HTTP too.** Every HTTP route acts as the human. Anything that can reach the plugin's HTTP API through cc's proxy (`$CONDUCTOR_URL/plugins/code-protocol/api/…`) can therefore perform a human sign-off, a reopen or a reassignment, and that includes a worker session with `curl`.
- **The HTTP API amounts to running commands on the host.** The same unauthenticated surface can author a protocol with any `command.shell`, start a run of it in any project and trigger the check. Treat access to the plugin's HTTP API as access to cc exec.
- **Command targets follow the run.** A command step without its own `command.project` runs in the run's current project/worktree, which a human can change with `PATCH /api/runs/:id`.
- **Assignments are not validated.** `conductorSessionId` is stored as given, never checked against live sessions; messages to a wrong id fail or wait until they expire.
- **Artifact reads need GNU `realpath`.** The containment check runs `realpath -m` on the target system.
- **Artifact containment is realpath-based.** It follows symlinks, but a hard link inside the root to a file outside it is read as an ordinary file, and a file swapped between the containment check and the read (a check-then-read race) is not detected.
- **History is partly summarized.** A step's trail keeps its latest `TRAIL_MAX_ENTRIES` entries as summaries. Stored in full are: the step's current pending proof and current sign-off; each checklist item's current proof, pending or accepted; and, per step and per checklist item, one `lastCleared` copy of the most recently reopened, rejected or auto-rejected proof or sign-off. Each new clear replaces that copy, so proof cleared before it survives only as a trail summary.
- **Gating is advisory.** The plugin never blocks cc's own spawn or merge tools.
- **Command output is a tail.** Only the last `OUTPUT_TAIL_BYTES` of each stream is stored. If a command writes more than `COMMAND_MAX_OUTPUT_BYTES`, cc kills it and returns no output, so the check fails (`EXEC_OUTPUT_TOO_LARGE`) with empty tails.
- **Conductor messages arrive mid-turn.** A busy conductor gets each message as a mid-turn steer.
- **The UI is built by `npm install`.** With devDependencies skipped (`NODE_ENV=production`, `npm_config_omit=dev`) there is no `frontend/dist` and the page answers a plain-text 503; the API and MCP tools still work.
- **Humans cannot accept or reject proof in the UI.** By design: workers submit, conductors accept or reject (MCP). The page offers sign-off, reopen, run check, assignment and start run.
- **A param pattern is author-supplied.** A catastrophic regular expression can stall the plugin on `start_run` (a value is bounded by `PARAM_VALUE_MAX_CHARS`).
- **Editing a child protocol's params does not re-validate its parents.** A stale sub-protocol mapping is refused by `start_run`, not when the child is saved.
- **File artifacts are live pointers.** There is no commit pinning. Only a line range is snapshotted, at submit time.
