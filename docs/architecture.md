# Architecture

The contracts are in [protocol.md](protocol.md) and the behaviour in [features.md](features.md).

## Module map

| Module | Responsibility |
|---|---|
| `server.js` | Wiring only. Reads env (`dataDirFromEnv`), builds the cc client and app (`buildApp`), creates the HTTP server (`createServer`: CSP and nosniff on every response, `/api` first, then the allowlisted `frontend/dist` (`ASSET_RE`; realpath containment; a plain-text 503 for `/` and `.html` while `frontend/dist/index.html` is missing, 404 for every other path), then a terminal 404 and an error handler that answers only the status text), listens with EADDRINUSE retry, and starts the notifier. It auto-starts only when run directly. |
| `src/wire.js` | `buildApp({dataDir, cc, now, schedule, checkWaitMs})` builds and loads the store, then builds the notifier and the engine, which share one change `EventEmitter`. Used by `server.js` and the tests. |
| `src/limits.js` | Every numeric limit and constant. |
| `src/errors.js` | `CodedError(code, message, details?)` and `HTTP_STATUS`. |
| `src/ids.js` | `newProtocolId` / `newRunId` / `newMessageId`, `PROTOCOL_ID_RE`, `RUN_ID_RE`, `SLUG_RE`. |
| `src/mutex.js` | `withLock(key, fn)`: a per-key promise chain. |
| `src/store.js` | The file store: in-memory maps loaded at start, plus atomic single-file writes. |
| `src/validate.js` | `validateProtocol`: shape, ids, decisions, dependencies, conditions (`checkConditions`), cycles (same-phase conditions included), sub-protocol references and cycles. `STEP_TYPES`, `DECIDERS`. |
| `src/params.js` | Run-parameter rules shared by validate, views and engine: `placeholdersIn` / `substitute`, the template-field walkers `mapStepTemplates` / `mapPhaseTemplates`, `compilePattern`, `checkParams`, `resolveChildParams`, `checkParamTree`, `envName` / `paramEnv`. |
| `src/migrate.js` | One-shot, idempotent upgrades of stored protocols and runs (`migrateProtocol`, `migrateRun`), called by `store.load`. |
| `src/identity.js` | `actorFromCaller`, `HUMAN`, `PLUGIN`, `requireSession`, `requireConductor`, `isAssigned`. |
| `src/gating.js` | Pure rules over a run: `conditionOf` / `phaseConditionOf` (a condition resolved to `active`/`pending`/`skipped` with its root decision and option), `isSkipped`, `isSettled` (done or skipped), `phaseLocked`, `depsDone`, `phaseStatus`, `runDone`, `viewStatus`, `dependentsClosure`, `progress`, `quorumTally`. `conditionOf`, `phaseConditionOf`, `isSkipped`, `isSettled`, `phaseLocked`, `pendingDeps`, `depsDone`, `phaseStatus` and `viewStatus` take an optional `stepIndex`, so a view builds it once; `runDone`, `dependentsClosure` and `progress` build their own. |
| `src/engine.js` | Every operation, the transaction, `settle`, the reopen cascade and the command-check lifecycle. Emits `change` events. |
| `src/trail.js` | The bounded trail: `appendTrail` (summarizes submissions and attestations, trims to `TRAIL_MAX_ENTRIES`, counts `trailDropped`), `submissionSummary`, `dropOutputTails`. Used by the engine, the notifier and store recovery. |
| `src/sanitize.js` | Text safety: `terminalSafe` (MCP text replies and every refusal), `scrubDeep` (refusal details), `messageTitle` (titles in conductor messages). |
| `src/artifacts.js` | Artifact parsing (content counts toward the per-submission `ARTIFACT_TEXT_TOTAL_MAX_CHARS` budget; snapshots are added at read time), target resolution and scope (`ARTIFACT_TARGET_FORBIDDEN`), and verification plus line snapshots through `READ_SCRIPT` run by cc exec on the target system. |
| `src/runner.js` | Command target resolution and `executeCheck`, which maps a cc exec response to a CheckResult and never throws. |
| `src/cc.js` | cc client: `exec`, `sendPrompt` (never throws), `instances`. |
| `src/notifier.js` | Persisted outbox and delivery to the run tree's assigned conductor. |
| `src/views.js` | JSON views and text renderers, shared by MCP and HTTP. |
| `src/mcp.js` | `createMcp(engine)`: the tool dispatch map → engine, format handling and refusal mapping. |
| `src/routes.js` | `buildRoutes({engine, cc, sseMaxClients})`: the HTTP API, `POST /api/mcp` and SSE (stream cap; a stream whose write cannot be buffered is destroyed). Unexpected errors answer a fixed message and are logged. |

The page is `frontend/` (React, built to `frontend/dist`): see [frontend.md](frontend.md).

Dependency direction: `routes`/`mcp` → `views` + `engine` → `gating`, `validate`, `artifacts`, `runner`, `notifier`, `store` → `cc`, `mutex`. The engine never imports the HTTP or MCP layers.

## On-disk layout

Everything lives under `CONDUCTOR_PLUGIN_DATA_DIR`. Directories are created with mode `0700` and files with `0600`.

```
<data dir>/
  protocols/<p-id>.json    one Protocol record
  runs/<r-id>.json         one Run record
  outbox.json              {messages:[…]} queued conductor messages
```

- Record file names are built only from server-generated ids that pass `PROTOCOL_ID_RE` / `RUN_ID_RE`. Any other id reads as unknown, and the path builder throws on it.
- Load reads every record into memory. A file that fails to parse, or whose `id` differs from its file name, throws an error naming the file, and the backend refuses to start.
- Each write is `atomicWrite`: a temp file, then a rename. A failed write removes its temp file.

### Run record

```js
{ id, title, protocolId, protocolName,
  definition: { revision, phases },               // root snapshot
  params: { [paramId]: value },                    // validated at start, immutable, declaration order
  definitions: { [protocolId]: { name, revision, params, phases } },  // every protocol reachable through subprotocol steps, root included
  status: "active"|"done", completedAt, conductorSessionId /* root only; null on child runs */,
  project, worktree, parent: {runId, stepId}|null, createdAt, createdBy: Actor,
  steps: { [stepId]: { status, submission, signoff, lastCleared /* one full cleared copy */, trail, trailDropped? /* entries trimmed by appendTrail */,
                       items? /* checklist */, attestations? /* quorum */, check? /* command */, childRunId? /* subprotocol */ } } }
```

- Stored step status is `open`, `in-progress`, `proof-submitted` or `done`. `locked`, `pending` and `skipped` are derived by `viewStatus`.
- **Skipped is derived, never stored.** It is a pure function of the decision step's stored `signoff.option` (`conditionOf`). A decision is final once done, so the derived state never changes after it is known, and a run carries no field for it.
- A decision's choice is `submission.option`, carried into `signoff` by `complete` and into `lastCleared` on a rejection. Every other submission has no `option` key (`makeSubmission`). A decision step's initial state is the plain one (no type field).
- Protocols and runs stored without `when`, `decision` or `option` are exactly the unconditional shape: they load and run unchanged, with no migration for those fields (`tests/store.test.mjs`). Run parameters are migrated: see Migrations.
- A child run copies its parent's `definitions` and takes its own `definition` from them. The protocol store is never read again for a running tree.
- `params` holds only declared ids. The run's snapshot and trail keep raw `{{id}}` templates; `views.js` substitutes at read time.

### Migrations

`store.load` runs `migrateProtocol` / `migrateRun` (`src/migrate.js`) on every record before `recoverInterruptedChecks`, and writes only the records that changed.

- Protocols: `params` → `[]`; every subprotocol step without `params` → `{}`.
- Runs: `params` → `{}`; every `definitions[*]` without `params` → `[]`; every subprotocol step in `definitions[*].phases` and `definition.phases` without `params` → `{}`.
- Idempotent (a second load changes nothing) and add-only. Application code assumes the migrated shape (`tests/store.test.mjs`).

### Outbox message

`{id, runId, stepId, text, folded, createdAt, attempts, lastError, nextAttemptAt}`. At most one pending message per run, plus at most one being sent (see Notifier lifecycle). `folded` counts the messages it has absorbed (the wire text says so). `nextAttemptAt` is epoch ms; 0 means now.

## Locking and transactions

- One mutex key per store: its `dataDir`. Engine mutations and notifier outbox writes all run under `withLock(store.dataDir, …)`, so one store has a single write path. Tests that open several engines on different temp dirs never contend.
- `mutate(fn)` runs inside the lock on a transaction (`openTx`):
  - `tx.run(id)` returns a `structuredClone` of the stored run. `tx.add` and `tx.remove` stage new and deleted runs.
  - `commit()` writes only runs whose JSON changed, then the engine emits one `change` event per written or deleted record.
  - A refusal thrown inside `fn` discards the transaction, so a refused call leaves no trace (not even a trail entry).
- Long cc calls run **outside** the lock: artifact reads in `submitProof` and `humanSignoff`, and the exec in `runCheck`. The guard runs once before the call and again inside the lock before applying, so a state change in between is caught.
- The notifier calls `enqueue` and `dropRuns` inside the caller's lock, and takes the lock itself around each delivery outcome.

## State machine and settle

- Each operation checks its refusals in the order listed in [protocol.md](protocol.md), then applies its transition.
- `gateBegin` (for an open step: `requireApplies`, which refuses `STEP_SKIPPED` then `CONDITION_PENDING`, then a locked phase) and `gateComplete` (phase unlocked and every dependency settled) are the only gate checks. A pending conditional step cannot start, so a skipped step always has stored status `open` and no evidence, and `review_proof` / `attest` on it meet `NO_PENDING_PROOF`.
- `requireOption` checks a decision submission's `option` (`submitProof`, `humanSignoff`); `requireNotHuman` refuses MCP actors on human steps and human-decided decisions.
- `complete(st, submission, actor, event)` is the only path into `done`. It records `signoff = submission + acceptedBy/At` and appends the trail entry (a summary).
- Every trail write goes through `appendTrail`. Before a reopen, rejection or quorum auto-reject clears a submission or sign-off, `keepCleared` moves it to the holder's (step's or item's) `lastCleared`, replacing the previous copy.
- A run file's growth is therefore bounded per step by `TRAIL_MAX_ENTRIES` summarized entries, plus the current full submission or sign-off, plus one `lastCleared` copy (and the same per checklist item). `tests/bounds.test.mjs` loops the worker-only quorum cycle and the HTTP signoff/reopen cycle and pins the bound, with the arithmetic in a comment.
- `settle(tx, run)` runs after every step mutation:
  1. Loop to a fixed point. A quorum step that is `proof-submitted` with `quorumTally(...).met`, or a subprotocol step whose child run is done, completes if `canComplete` (phase unlocked and dependencies done). Its actor is `PLUGIN`.
  2. Recompute `status` and `completedAt`.
  3. If the status changed and the run has a parent:
     - done → settle the parent;
     - active → reopen the parent's subprotocol step (if done) through `reopenWithCascade`, then settle the parent.
- Reopen: `reopenWithCascade` reopens the step, then every **done** step in `dependentsClosure`. Later phases re-lock implicitly, because `phaseLocked` is derived from stored statuses.
- `dependentsClosure` never includes a decision nor passes through one, so every cascade stops at a decision: a direct reopen, an item reopen, and a child run's reopen propagated through `settle`.
- **Decision finality** holds because the only ways out of `done` are a direct reopen (refused `DECISION_FINAL` for a decision), a cascade (stops at decisions), an item reopen (decisions have no items) and a child-run reopen (goes through `reopenWithCascade`). So every skipped or applying state under a done decision is stable, including across a re-lock of its phase.

## Command-check lifecycle

1. **Start** (`runCheck`, inside the lock): run the refusals, resolve the target, set `check.status = "running"` (open → in-progress), add a `check-started` trail entry, commit.
2. **Execute** (outside the lock): `executeCheck` → `cc.exec` with the fetch deadline `timeoutMs + EXEC_FETCH_SLACK_MS`. The exec promise is tracked in `inflight`, and `engine.idle()` awaits all of them.
3. **Record** (`recordCheck`, inside the lock):
   - Ignore the result if the step's check is no longer the one started (matched on `startedAt`).
   - `dropOutputTails`: null the tails of every check already on the step: in the trail and in `lastCleared`.
   - Store the CheckResult and add `check-finished`.
   - A pass with the gate open completes the step.
   - Run `settle`.
   - If no MCP caller is waiting for the result, enqueue the conductor message.
4. **Wait:**
   - MCP callers wait up to `checkWaitMs` (`CHECK_WAIT_MS`). The timer callback clears `ctx.awaiting` synchronously. A record that finds `awaiting` false enqueues the message; one that finds it true resolves the race first.
   - HTTP passes `wait: 0`, so its result is always messaged.
5. **Recovery:** `store.load()` runs `dropOutputTails` on the step, then turns any `running` check into `failed` / `INTERRUPTED` with a `check-finished` entry. This is idempotent.

## Notifier lifecycle

- `enqueue(runId, stepId, text)` (inside the caller's lock) coalesces: it replaces the run's pending message, unless that message is in flight (`inFlightId`, set for the duration of `sendPrompt`). The replacement gets `folded + 1` and inherits `attempts`, `lastError` and `nextAttemptAt`. With no pending message, or only an in-flight one, it adds a new message with `folded` 0.
- `kick()` starts a delivery pass. Passes never overlap: a kick during a pass schedules one more pass.
- Each pass handles every message in turn:
  - The run is gone → drop the message.
  - The run tree has no conductor → skip, without counting an attempt, and arm a timer for its expiry; past `NOTIFY_UNASSIGNED_TTL_MS` since `createdAt` → remove it with a `notify-failed` trail entry.
  - `nextAttemptAt` is in the future → arm a retry timer.
  - Otherwise → `cc.sendPrompt(root.conductorSessionId, text)`:
    - delivered → remove the message;
    - refused or unreachable → `attempts+1`, `lastError`, `nextAttemptAt = now + NOTIFY_RETRY_MS`, and arm the timer. If an update for the run was queued during the send, the failed message is folded into it (`folded` summed, the higher `attempts` kept), so one message per run stays pending;
    - at `NOTIFY_MAX_ATTEMPTS` → remove the message and append a `notify-failed` trail entry (with a `change` event).
- Kick triggers:
  - `start()` (server boot);
  - human sign-off;
  - a recorded check;
  - `claim_run`;
  - a PATCH that touches `conductorSessionId`;
  - the retry timer.
- Time (`now`) and the timer (`schedule`) are injected.

## Test patterns

- `npm test` runs the typecheck, then `npm run test:server` (`tests/run.mjs`, which drives `node:test` serially through its API), then `npm run test:ui` (Vitest + happy-dom over `frontend/src`; see [frontend.md](frontend.md#tests)).
- `tests/_helpers.mjs`:
  - deletes `process.env.PROJECTS_ROOT` at import;
  - `freshDataDir()` creates a temp data dir per test, and `cleanup()` (in `afterEach`) closes fakes and servers, then removes the dirs;
  - `fakeCc()` is an in-process HTTP server on port 0 serving `POST /api/exec`, `POST /mcp/tools/send_prompt` and `GET /api/instances` from programmable handlers. Every request that reaches the routes is recorded; one a `setHost` handler answers is not. A handler may return a held promise to model a long command. `setHost((req, res) => boolean)` is a raw hook consulted before any route: returning `true` means it answered (the harness uses it to serve cc's root files and proxy the plugin page);
  - `localExec(roots)` is an exec handler that really runs the argv in a temp dir per target, so artifact tests exercise `READ_SCRIPT` against real files and symlinks;
  - `makeEngine()` is `buildApp` wired to a fake cc, a fake clock (`clock.tick`) and a recording scheduler (`sched.runAll`);
  - provides the callers `CONDUCTOR`, `OTHER_CONDUCTOR`, `WORKER_A/B/C`, `ANON`; the protocol builders `step`, `phase`, `protocolBody`, `startRunOf`; and the refusal assertion `refused(promise, code)`.
- A restart is modelled by a second `makeEngine({dataDir})` on the same dir. No test boots `node server.js`. HTTP tests use `createServer` on port 0. `startServer(h, {distDir, sseMaxClients})` serves a fixture build; `tests/server.test.mjs` covers the dist allowlist and the 503, `tests/dist.test.mjs` the real build.
- `npm run harness` drives the built page in Chromium against `fakeCc()` ([frontend.md](frontend.md#harness)).
- `tests/mcp.test.mjs` validates every json reply against the tool's manifest `outputSchema`, using `tests/_jsonSchemaSubset.mjs`, a port of cc's `src/mcp/jsonSchemaSubset.ts`.
- `tests/decision.test.mjs` covers decisions and conditions end to end: both deciders, pending and skipped refusals, finality and cascades (child runs included), phase and nested conditions, cross-phase branches, sub-protocol and quorum steps on branches, progress counts.
- `tests/routes.test.mjs` parses the status table in `docs/protocol.md`, requires it to equal `HTTP_STATUS`, and drives every code through HTTP or `POST /api/mcp`.
- `tests/limits.test.mjs` pins that the worst-case submission body (every char JSON-escaped to 6 bytes) fits `HTTP_BODY_MAX_BYTES`, and that the worst-case param prelude fits Linux `MAX_ARG_STRLEN`.
- `tests/params.test.mjs` covers run parameters. Its shell-safety tests: one asserts the exec body's `shell` is the definition's byte for byte with a hostile value only under `env`; the other makes the fake exec handler run `sh -c body.shell` with `{...process.env, ...body.env}` in a temp dir and checks the value arrived as data (the file holds it exactly, no injected file exists).
- `tests/manifest.test.mjs` re-checks the manifest against cc's flat input-schema subset (`checkSchemaSubset` in cc's `src/plugins/manifest.ts`) and pins `CHECK_WAIT_MS` < `mcp.timeoutMs` ≤ cc's `MCP_TIMEOUT_CAP`.
