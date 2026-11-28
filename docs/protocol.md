# Protocol — interface contracts

The behaviour behind these contracts is in [features.md](features.md). Every numeric limit named here is a constant in `src/limits.js`.

## Identity

| Surface | Actor |
|---|---|
| MCP, `caller.sessionId` null or absent | anonymous: may only call read tools; every mutating tool refuses with `CALLER_ANONYMOUS` |
| MCP, `caller.project === ".conduct"` | conductor `{kind:"conductor", sessionId}` |
| MCP, any other session | worker `{kind:"worker", sessionId}` |
| Every HTTP route | human `{kind:"human", sessionId:null}` |
| Plugin-derived transitions (quorum met, child run done, command pass, quorum failure) | `{kind:"plugin", sessionId:null}` |

- The rule lives in `actorFromCaller` in `src/identity.js`. The backend enforces every sign-off rule on the actor. Tool `audience` only steers which tools a session is offered.
- **Identity is advisory.** cc's `/mcp` has no auth, so any local process can claim any `caller`.
- **The HTTP API acts as the human, unauthenticated.** Anything that can reach it through cc's proxy (`$CONDUCTOR_URL/plugins/code-protocol/api/…`) can perform a human sign-off, a reopen, or an assignment.
- **The HTTP API is equivalent to running commands on the host.** It can author a protocol with any `command.shell`, start a run of it (`POST /api/runs`) and run the check (`POST …/check`). That command runs through cc exec in any project the caller names.
- **`conductorSessionId` is not checked against live sessions.** `POST /api/runs` and `PATCH /api/runs/:id` store any string. A wrong id only means conductor messages wait, then expire after `NOTIFY_UNASSIGNED_TTL_MS`, or fail to send.
- **Artifact scope:** a worker's file artifacts must target the run's own project/worktree (`ARTIFACT_TARGET_FORBIDDEN` otherwise). The assigned conductor and a human may name any project/worktree.

## MCP tools

Endpoint: `POST /api/mcp`. cc's proxy strips `/plugins/code-protocol`, and the envelope is `{tool, arguments, caller, format}`. Tool names are namespaced `code-protocol__<name>` by cc.

| Tool | Audience | Arguments | json result (`structured`) |
|---|---|---|---|
| `list_protocols` | all | — | `{protocols:[ProtocolSummary]}` |
| `describe_protocol` | all | `protocolId` | `{protocol: Protocol}` |
| `start_run` | conductor | `protocolId`, `title?`, `project?`, `worktree?`, `params?` (`{<paramId>: value}`, see Run parameters) | `{run: RunView}` |
| `list_runs` | all | `status?` `active`\|`done`\|`all` (default `active`) | `{runs:[RunBrief]}` |
| `get_run` | all | `runId`, `stepId?` | `{run: RunView}`; with `stepId`: `{run: RunBrief, step: StepDetail}` |
| `claim_run` | conductor | `runId`, `force?` | `{run: RunView}` |
| `start_step` | all | `runId`, `stepId` | `{run: RunBrief, step: StepView}` |
| `submit_proof` | all | `runId`, `stepId`, `itemId?`, `option?` (decision steps: the chosen option id), `proof`, `artifacts?`, `accept?` | `{run: RunBrief, step: StepView}` |
| `review_proof` | conductor | `runId`, `stepId`, `itemId?`, `verdict` `accept`\|`reject`, `reason?` | `{run: RunBrief, step: StepView}` |
| `attest` | worker | `runId`, `stepId`, `verdict` `approve`\|`object`, `note?` | `{run: RunBrief, step: StepView}` |
| `run_check` | all | `runId`, `stepId` | `{run: RunBrief, step: StepView}` (`step.check`) |
| `reopen_step` | conductor | `runId`, `stepId`, `itemId?`, `reason` | `{run: RunBrief, step: StepView}` |

- The tool descriptions, input schemas and output schemas live in `conductor.plugin.json`. Every tool is typed, so it is available in json format.
- **text format** (the default) answers `{text}`:
  - list tools: one line per row; `list_protocols` ends a protocol's line with ` · params: <id>, …` when it declares any;
  - `get_run`: a header, then `## <phase> [status]` and one `[status] <stepId> — <title> (<type>)` line per step, with hints. Proof previews are cut to `TEXT_PROOF_PREVIEW_CHARS`. Step counts read `<done>/<steps> steps[ · <n> skipped]` (in the header, in `list_runs` lines and in mutation lines). Condition and decision hints:
    - skipped: `  not applicable: <decision title> chose <option label>`;
    - pending: `  waiting on decision <decisionId>`;
    - decision: `  decision (<decider>): options <id>=<label>, …; chosen: <id|none>`, plus `  proposed: <id>` while a submission is pending;
  - `describe_protocol`: a conditional step adds `when <decision> ∈ {<options>}` to its detail, a conditional phase adds it to its `## <n>. <title> [<id>]` line, a decision adds `decides (<decider>): <question preview> — <id>: <label> | …`, and a sub-protocol step adds `sub-protocol <protocolId>[ with <k>=<value>, …]`. When the protocol declares params, a `params:` block follows the description, one line per param: `  <id> — <label> (pattern <pattern>)`. Placeholders stay raw;
  - `get_run` (and `start_run`, `claim_run`): after the header, when the run has params, one line `params: <id>=<JSON string>, …`;
  - `get_run` with `stepId`: the current pending proof, the sign-off, the step's last cleared proof and each checklist item's current and last cleared proof, all printed in full; then hints (without repeating the pending proof) and the trail (entries carry summaries, see below);
  - step mutations: `step <id>: <status>[ · check <check status>[ (exit <n>|<code>)]][ · child run <runId>][ · chose <option>] · run <run status> (<done>/<total> steps[ · <n> skipped])`. The check part appears on command steps that have a check, the child-run part on sub-protocol steps that have started one, and the chose part on a done decision;
  - a trail entry whose submission carries an option adds `    option: <id>`;
  - every text reply has C0/C1 control characters (ANSI escapes included), Unicode format controls (category Cf: bidi overrides, zero-width characters, BOM) and U+2028/U+2029 removed, keeping newline and tab (`terminalSafe` in `src/sanitize.js`). json success replies carry the stored strings unchanged.
- **Errors:**
  - A missing `tool` or a bad `format` → HTTP 400 `{error}`.
  - An unknown tool → 200 `{error, code:"TOOL_UNKNOWN"}`.
  - A refusal → 200 `{error, code, details?}`. Refusals embed caller input (ids, paths, names), so `error` and every string in `details` pass through `terminalSafe` in both formats; the HTTP API's refusal bodies do the same.
  - An unexpected failure → 200 `{error, code:"INTERNAL"}`.

### Refusal order per operation

Each operation refuses at the first failing check, in this order (`INVALID_ARGUMENT` marks where argument checks run):

| Operation | Order |
|---|---|
| `start_run` (MCP) / `POST /api/runs` | `CALLER_ANONYMOUS`, `NOT_CONDUCTOR` (MCP), `PROTOCOL_UNKNOWN`, `INVALID_ARGUMENT` (title, project, worktree, conductorSessionId, `params`: shape, undeclared, missing, invalid, mismatch; then the sub-protocol tree's params, with `details.via`) |
| `claim_run` | `CALLER_ANONYMOUS`, `NOT_CONDUCTOR`, `INVALID_ARGUMENT` (force), `RUN_UNKNOWN`, `ASSIGNED_ELSEWHERE` (details `{conductorSessionId}`) |
| `start_step` | `CALLER_ANONYMOUS`, `RUN_UNKNOWN`, `STEP_UNKNOWN`, `STEP_SKIPPED`, `CONDITION_PENDING`, `PHASE_LOCKED` (those three from open), `INVALID_TRANSITION`, `INVALID_ARGUMENT` (a sub-protocol step whose resolved params no longer fit the child's snapshot; `details.via` = `[stepId]`) |
| `submit_proof` | `CALLER_ANONYMOUS`, `INVALID_ARGUMENT` (proof, accept, itemId, option), `RUN_UNKNOWN`, `STEP_UNKNOWN`, `HUMAN_ONLY` (human step or human-decided decision), `WRONG_STEP_TYPE` (command), `DERIVED_STEP` (subprotocol), `WRONG_STEP_TYPE` (itemId on non-checklist), `ITEM_UNKNOWN`, `WRONG_STEP_TYPE` (option on non-decision), `INVALID_ARGUMENT` (no option on a decision), `OPTION_UNKNOWN`, `STEP_SKIPPED`, `CONDITION_PENDING`, `PHASE_LOCKED` (those three from open), `INVALID_TRANSITION` (step, then item), `CHECKLIST_INCOMPLETE` (details `{pending}`), `ARTIFACTS_REQUIRED`, `ARTIFACT_INVALID`; with `accept:true`: `NOT_ASSIGNED_CONDUCTOR`, `WRONG_STEP_TYPE` (quorum), `PHASE_LOCKED`, `DEPS_INCOMPLETE` (details `{pending}`; not for an item); then per file artifact `TARGET_MISSING`, `ARTIFACT_TARGET_FORBIDDEN`; then `ARTIFACT_UNREADABLE` |
| `review_proof` | `CALLER_ANONYMOUS`, `INVALID_ARGUMENT` (verdict, itemId), `RUN_UNKNOWN`, `STEP_UNKNOWN`, `HUMAN_ONLY` (human step or human-decided decision), `NOT_ASSIGNED_CONDUCTOR`, `WRONG_STEP_TYPE` (itemId on non-checklist), `ITEM_UNKNOWN`, `NO_PENDING_PROOF`; reject: `INVALID_ARGUMENT` (reason); accept of a step: `WRONG_STEP_TYPE` (quorum), `PHASE_LOCKED`, `DEPS_INCOMPLETE` (item acceptance is not gated) |
| `attest` | `CALLER_ANONYMOUS`, `INVALID_ARGUMENT` (verdict, note), `RUN_UNKNOWN`, `STEP_UNKNOWN`, `HUMAN_ONLY`, `NOT_WORKER`, `WRONG_STEP_TYPE`, `NO_PENDING_PROOF`, `SUBMITTER_CANNOT_ATTEST`, `ALREADY_ATTESTED`, `QUORUM_CLOSED` |
| `run_check` / `POST …/check` | `CALLER_ANONYMOUS`, `RUN_UNKNOWN`, `STEP_UNKNOWN`, `HUMAN_ONLY` (MCP), `WRONG_STEP_TYPE`, `INVALID_TRANSITION` (done), `CHECK_RUNNING`, `STEP_SKIPPED`, `CONDITION_PENDING` (both from open), `PHASE_LOCKED`, `DEPS_INCOMPLETE`, `TARGET_MISSING` |
| `reopen_step` / `POST …/reopen` | `CALLER_ANONYMOUS`, `INVALID_ARGUMENT` (itemId), `RUN_UNKNOWN`, `STEP_UNKNOWN`, `NOT_ASSIGNED_CONDUCTOR` (MCP), `DERIVED_STEP`, `STEP_SKIPPED`, `DECISION_FINAL` (a done decision), `WRONG_STEP_TYPE` (itemId on non-checklist), `ITEM_UNKNOWN`, `INVALID_TRANSITION` (details `{status}`, plus `itemId` for an item), `INVALID_ARGUMENT` (reason) |
| `POST …/signoff` | `INVALID_ARGUMENT` (proof, option), `RUN_UNKNOWN`, `STEP_UNKNOWN`, `WRONG_STEP_TYPE` (neither a human step nor a human-decided decision; option on a human step), `INVALID_ARGUMENT` (no option on a decision), `OPTION_UNKNOWN`, `INVALID_TRANSITION` (done), `STEP_SKIPPED`, `CONDITION_PENDING` (both from open), `PHASE_LOCKED`, `DEPS_INCOMPLETE`, `ARTIFACTS_REQUIRED`, `ARTIFACT_INVALID`, `TARGET_MISSING`, `ARTIFACT_UNREADABLE` |
| `PATCH /api/runs/:id` | `INVALID_ARGUMENT` (body keys), `RUN_UNKNOWN`, `INVALID_ARGUMENT` (values) |

`INVALID_TRANSITION` carries `details.status`, plus `details.itemId` when the refusal is about a checklist item. `STEP_SKIPPED` carries `{decisionId, option}` (the root decision and the option it chose), `CONDITION_PENDING` `{decisionId}`, `OPTION_UNKNOWN` `{options}` (the decision's option ids). A param refusal (`INVALID_ARGUMENT` at start) carries `{param, reason: undeclared|missing|invalid|mismatch, pattern?, via?}`: `pattern` on `mismatch`, `via` (the sub-protocol step ids from the root run) when a descendant run's params are the ones refused; `params` that is not an object has `{reason: "invalid"}` only.

## Views

Built in `src/views.js` and shared by MCP and HTTP.

- `ProtocolSummary = {id, name, description, params:[{id, label, pattern}], phases, steps, revision, updatedAt}`. `phases` and `steps` are counts.
- `RunBrief`:
  - fields: `{id, title, protocolId, protocolName, status, conductorSessionId, project, worktree, parent, progress:{steps, stepsDone, stepsSkipped, phases, phasesComplete, phasesSkipped}, createdAt, completedAt}`;
  - `stepsDone` counts done steps and `stepsSkipped` skipped ones (never both); `phasesComplete` counts complete phases that are not skipped, `phasesSkipped` skipped phases;
  - `status` is `active`|`done`;
  - `conductorSessionId` is the run tree root's assignment;
  - `parent` is `{runId, stepId}` or null.
- `RunView = RunBrief + {params:[{id, label, value}], phases:[{id, title, status: locked|active|complete|skipped, when, condition, steps:[StepView]}]}`. A phase's `when` is its stored condition or null; `condition` is its resolved `ConditionView` or null. `params` lists the run's declared params in declaration order, labels from the run's snapshot.
- **Substitution:** `runView` and `stepView` apply `substitute` (`src/params.js`) with the run's params to every template field (see Run parameters): phase and step `title`, `dod`, checklist `items[].text`, `decision.question`, `decision.options[].label`, and `ConditionView.decisionTitle` / `optionLabel`. `Protocol` (`describe_protocol`, `GET /api/protocols/:id`) and `GET /api/runs/:id`'s `definition` stay raw.
- `StepView`:
  - fields: `{id, title, type, dod, status, locked, dependsOn, depsDone, artifactsRequired, when, condition, submission, signoff, lastCleared}`, plus type-specific fields;
  - `when` is the step's stored condition or null; `condition` is null for a step with no condition (its own or its phase's), else `ConditionView = {state: active|pending|skipped, decisionId, decisionTitle, option, optionLabel}` (`option`, `optionLabel` null while pending; a skipped step names the root decision that skipped it);
  - `depsDone` counts a skipped dependency as done;
  - `lastCleared` is `LastCleared` or null;
  - checklist: `items:[{id, text, status: open|proof-submitted|accepted, submission, lastCleared}]`;
  - quorum: `quorum:{required, of, approvals, objections}`, `attestations:[{actor, verdict, note, at}]`;
  - command: `check` (CheckResult or null);
  - subprotocol: `childRunId`;
  - decision: `decision:{question, decider, options:[{id, label}], chosen}`, where `chosen` is the signed-off option id, null until done.
- `StepDetail = StepView + {trail, trailDropped}`. A trail keeps the latest `TRAIL_MAX_ENTRIES` entries; `trailDropped` counts the older ones removed.
- `status`: `skipped`, `pending` or `locked` (all derived, in that priority; `pending` only for an open step), `open`, `in-progress`, `proof-submitted` or `done`.
- `Submission = {proof, artifacts:[ArtifactRecord], option?, submittedBy: Actor, submittedAt, acceptedBy?, acceptedAt?}`. `option` is present only on a decision's submission. A command pass adds `check`. Full submissions exist only on a step's current `submission` and `signoff`, on each checklist item's current `submission`, and in `lastCleared`.
- `LastCleared = {event: "reopened"|"rejected"|"quorum-failed", at, by: Actor, submission: Submission}`: the most recently cleared submission or sign-off of a step or checklist item, in full. Each clear replaces it.
- `SubmissionSummary` (`submissionSummary` in `src/trail.js`) is what trail entries carry instead:
  - `{proofPreview, proofChars, option?, artifactCount, artifacts, submittedBy, submittedAt, acceptedBy?, acceptedAt?, check?}`;
  - `proofPreview` is the first `TRAIL_PREVIEW_CHARS` code points of the proof;
  - `artifacts` lists the first `TRAIL_SUMMARY_ARTIFACTS`: `{kind:"file", project, worktree, path, lines, snapshotChars}` or `{kind:"content", label, chars}` (path and label cut to `TRAIL_PREVIEW_CHARS`);
  - `check` has its output tails set to `null`.
- `ArtifactRecord`:
  - `{kind:"file", project, worktree, path, lines:{start,end}|null, snapshot:{text, truncated, capturedAt}|null}`;
  - `{kind:"content", label, text}`.
- `CheckResult`:
  - fields: `{status: running|passed|failed, command, target:{project, worktree}, startedAt, startedBy, finishedAt, exitCode, code, error, durationMs, stdoutTail, stderrTail, stdoutBytes, stderrBytes, truncated:{stdout, stderr}}`;
  - `code` is null, `EXEC_TIMEOUT`, `EXEC_OUTPUT_TOO_LARGE`, `EXEC_NO_EXIT_CODE` (cc answered 200 without an integer exit code: the process died on a signal), `INTERRUPTED`, `CONDUCTOR_UNAVAILABLE`, or any other cc refusal code (for example `PROJECT_UNKNOWN`);
  - only a step's latest CheckResult keeps its output. Every earlier check in the trail (`check-finished`, and a pass's copy inside `done` / `reopened` entries) has `stdoutTail` and `stderrTail` set to `null`; its exit code, code, timing and byte counts stay.
- `TrailEntry = {at, actor, event, itemId?, …}`. `submission` and `signoff` payloads are `SubmissionSummary`s. The events:

| Event | Payload |
|---|---|
| `started` | — |
| `submitted`, `accepted`, `signed-off`, `done` | `submission` |
| `rejected` | `reason`, `submission` |
| `attested` | `verdict`, `note` (at most `quorum.of` per submission) |
| `quorum-failed` | `reason`, `submission`, `attestations` (`[{actor, verdict, at}]`, notes are in the `attested` entries) |
| `check-started` | `command`, `target` |
| `check-finished` | `check` |
| `reopened` | `reason`, `cascadeFrom?`, `signoff` (or `submission` for an item) |
| `child-run-started` | `childRunId` |
| `notify-failed` | `text`, `attempts`, `lastError` (send failures, or `no conductor was assigned within …`) |

## HTTP API

- JSON in and out under `/api`. The body limit is `HTTP_BODY_MAX_BYTES`; a larger body is 413 `PAYLOAD_TOO_LARGE`.
- Success: 200; 201 on create, 202 on check start, 204 on delete.
- Refusal: `{error, code, details?}` with the status from the table below.
- A malformed JSON body → 400 `INVALID_ARGUMENT`. An unknown `/api` route → 404 `NOT_FOUND`.

| Method & path | Body / query | Returns |
|---|---|---|
| `GET /api/health` | — | `{ok:true}` |
| `POST /api/mcp` | cc forward envelope | MCP reply |
| `GET /api/protocols` | — | `{protocols:[ProtocolSummary]}` |
| `POST /api/protocols` | `{name, description?, params?, phases}` | 201 `{protocol}` (revision 1) |
| `GET /api/protocols/:id` | — | `{protocol}` |
| `PUT /api/protocols/:id` | `{revision, name, description?, params?, phases}` | `{protocol}` with revision+1; `REVISION_CONFLICT` (details `{revision}`) when `revision` ≠ stored |
| `DELETE /api/protocols/:id` | — | 204; `PROTOCOL_IN_USE` (details `{usedBy:[protocolId]}`) when another protocol's subprotocol step names it. Runs are unaffected. |
| `GET /api/runs` | `?status=active\|done\|all` (default `active`) | `{runs:[RunBrief]}` |
| `POST /api/runs` | `{protocolId, title?, project?, worktree?, conductorSessionId?, params?}` | 201 `{run: RunView}` |
| `GET /api/runs/:id` | — | `{run: RunView with every step's trail + definition}` |
| `PATCH /api/runs/:id` | any of `{title, project, worktree, conductorSessionId}`; `project`, `worktree`, `conductorSessionId` may be null | `{run: RunBrief}`. `conductorSessionId` applies to the run tree's root and is not checked against live sessions. A changed `project`/`worktree` retargets later command checks of steps without their own `command.project`, and later file artifacts. |
| `DELETE /api/runs/:id` | — | 204. Deletes the run, its descendants and their queued messages. `CHILD_RUN` for a child run. |
| `POST /api/runs/:id/steps/:stepId/signoff` | `{proof, option?, artifacts?}` | `{run: RunBrief, step: StepView}`. Human steps, and decisions with `decider: "human"` (`option` required there, refused elsewhere; `proof` is the justification). Queues the conductor message. |
| `POST /api/runs/:id/steps/:stepId/reopen` | `{reason, itemId?}` | `{run, step}` |
| `POST /api/runs/:id/steps/:stepId/check` | — | 202 `{run, step}` with `step.check.status:"running"`. The result arrives via SSE and the conductor message. |
| `GET /api/conductors` | — | `{conductors:[{sessionId, displayLabel, status}]}`: live `.conduct` sessions from cc. `CONDUCTOR_UNAVAILABLE` when cc is unreachable. |
| `GET /api/events` | — | SSE stream (below) |

### Static UI

- `GET /` serves the built page from `frontend/dist`, and its assets from `/` and `/assets/`. Only an allowlist is served (`ASSET_RE` in `server.js`): no `.map`, no dotfile, no `.vite/`, no symlink out of `frontend/dist`.
- While `frontend/dist/index.html` is missing, `/` and `.html` paths answer a plain-text 503 `UI not built — run npm install`; every other non-API path is 404 (`/pluginBridge.js` and `/pluginTheme.css` included). `/api/health` stays up.
- Every response, 404 and 503 included, carries `CSP` and `X-Content-Type-Options: nosniff`.

### SSE events

`GET /api/events` is `text/event-stream`:

- It opens with `: connected` and sends a `: keepalive` comment every 25 s.
- At most `SSE_MAX_CLIENTS` streams are open at once; one more is refused 503 `TOO_MANY_STREAMS`.
- A client that stops reading (a write that cannot be buffered) is disconnected; reconnect and re-read state.
- After every committed change it sends `data: {"type":"protocol"|"run","id":"…"}`, adding `"deleted":true` when the record was deleted.
- Read the changed record through the routes above.

### Refusal codes → HTTP status

`HTTP_STATUS` in `src/errors.js`:

| Status | Codes |
|---|---|
| 400 | `INVALID_ARGUMENT`, `DEFINITION_INVALID`, `ARTIFACT_INVALID`, `ARTIFACTS_REQUIRED` |
| 413 | `PAYLOAD_TOO_LARGE` |
| 403 | `CALLER_ANONYMOUS`, `NOT_CONDUCTOR`, `NOT_ASSIGNED_CONDUCTOR`, `NOT_WORKER`, `HUMAN_ONLY`, `SUBMITTER_CANNOT_ATTEST`, `ARTIFACT_TARGET_FORBIDDEN` (details `{index, project, worktree}`) |
| 404 | `PROTOCOL_UNKNOWN`, `RUN_UNKNOWN`, `STEP_UNKNOWN`, `ITEM_UNKNOWN`, `OPTION_UNKNOWN` (details `{options}`) |
| 409 | `PHASE_LOCKED`, `DEPS_INCOMPLETE`, `INVALID_TRANSITION`, `NO_PENDING_PROOF`, `ALREADY_ATTESTED`, `QUORUM_CLOSED`, `CHECKLIST_INCOMPLETE`, `CHECK_RUNNING`, `WRONG_STEP_TYPE`, `DERIVED_STEP`, `ASSIGNED_ELSEWHERE`, `REVISION_CONFLICT`, `PROTOCOL_IN_USE`, `CHILD_RUN`, `TARGET_MISSING`, `STEP_SKIPPED` (details `{decisionId, option}`), `CONDITION_PENDING` (details `{decisionId}`), `DECISION_FINAL` |
| 422 | `ARTIFACT_UNREADABLE` (details `{index, path, reason, code?}`) |
| 502 | `CONDUCTOR_UNAVAILABLE` |
| 503 | `TOO_MANY_STREAMS` |
| 500 | `INTERNAL` |

## Protocol definition schema

```js
{ name, description?, params?: [{ id, label, pattern }], phases: [
  { id, title, description?, steps: [
    { id, title, dod?, type, dependsOn?: [stepId], artifactsRequired?: boolean,
      when?:     { step, options: [optionId] },                   // any type: applies only on these options of decision `step`
      items?:    [{ id, text }],                                  // checklist (required there)
      command?:  { shell, project?, worktree?, timeoutMs? },      // command (required there)
      quorum?:   { required, of },                                // quorum (required there)
      decision?: { question, decider: "human"|"worker", options: [{ id, label }] },  // decision (required there)
      protocolId?: "p-…",                                          // subprotocol (required there)
      params?:   { [childParamId]: "literal or {{parentParamId}} template" } } ] } ] }  // subprotocol only
// a phase may also carry `when?: { step, options }`
```

- `type` is one of `STEP_TYPES` in `src/validate.js`: `freeform`, `checklist`, `human`, `command`, `quorum`, `subprotocol`, `decision`. `decider` is one of `DECIDERS`.
- A step's `when.step` names a decision step in an earlier phase or earlier in the same phase; a phase's names a decision in an earlier phase. `options` must be options of that decision. A step-level condition on a decision in the same phase counts as a dependency on it in the cycle check (`DEPENDENCY_CYCLE`).
- Phase, step, item and option ids match `SLUG_RE` in `src/ids.js`. Option ids are unique within their decision.
- Phase ids are unique in the protocol. Step ids are unique across the whole protocol. Item ids are unique within their step.
- A type-specific field is required for its type and refused on any other (`TYPE_FIELD_MISMATCH`). `artifactsRequired: true` is allowed only on freeform, checklist, quorum, human and decision steps.
- The stored form fills defaults:
  - `description` and `dod` default to `""`;
  - `dependsOn` defaults to `[]` (deduplicated);
  - `artifactsRequired` defaults to `false`;
  - `command` is normalized to `{shell, project|null, worktree|null, timeoutMs|null}`, where a null timeout means `COMMAND_DEFAULT_TIMEOUT_MS`;
  - `when` is stored only when given (no null default), with `options` deduplicated in author order; `decision` is `{question, decider, options:[{id, label}]}`.
- `params` defaults to `[]`; a subprotocol step stores `params` (default `{}`).
- Protocol records add `{id, revision, createdAt, updatedAt}`. `PUT` ignores any top-level field except `revision`, `name`, `description`, `params` and `phases`.
- Limits:
  - phases: 1..`PHASES_MAX`;
  - steps per phase: 1..`STEPS_PER_PHASE_MAX`;
  - checklist items: 1..`ITEMS_MAX`;
  - quorum: 1 ≤ `required` ≤ `of` ≤ `QUORUM_MAX`;
  - decision options: 2..`DECISION_OPTIONS_MAX`; `question` ≤ `TEXT_MAX_CHARS`; option labels ≤ `TITLE_MAX_CHARS`;
  - titles and names: ≤ `TITLE_MAX_CHARS`;
  - `dod` and descriptions: ≤ `TEXT_MAX_CHARS`;
  - `shell`: non-empty, ≤ `COMMAND_SHELL_MAX_CHARS`, no NUL;
  - `timeoutMs`: `COMMAND_MIN_TIMEOUT_MS`..`COMMAND_MAX_TIMEOUT_MS`;
  - params: ≤ `PARAMS_MAX`; `label` ≤ `TITLE_MAX_CHARS`; `pattern` non-empty, ≤ `PARAM_PATTERN_MAX_CHARS`, compiling on its own as a `u`-flag RegExp; a supplied or mapped value ≤ `PARAM_VALUE_MAX_CHARS`, no NUL.

A failed validation → `DEFINITION_INVALID` with `details.errors:[{path, code, message}]`, where `code` is one of:

| Code | Meaning |
|---|---|
| `FIELD_INVALID` | missing, mistyped, out-of-range or unknown field |
| `DUPLICATE_ID` | phase, step, item or option id reused |
| `DEPENDENCY_UNKNOWN` | `dependsOn` names no step |
| `DEPENDENCY_SELF` | a step depends on itself |
| `DEPENDENCY_CROSS_PHASE` | `dependsOn` names a step in another phase |
| `DEPENDENCY_CYCLE` | the message names the cycle (`a -> b -> a`) |
| `SUBPROTOCOL_UNKNOWN` | `protocolId` names no protocol |
| `SUBPROTOCOL_CYCLE` | the protocol reaches itself through sub-protocol steps, self-reference included |
| `TYPE_FIELD_MISMATCH` | a type-specific field (or `artifactsRequired`) on the wrong type |
| `CONDITION_UNKNOWN` | `when.step` names no step |
| `CONDITION_NOT_DECISION` | `when.step` names a step that is not a decision |
| `CONDITION_FORWARD` | the decision does not come first: for a step, a later phase or the same phase at the step's own index or later; for a phase, the same or a later phase |
| `CONDITION_OPTION_UNKNOWN` | an option id the decision lacks; the message lists its options |
| `PARAM_UNDECLARED` | a template field or a sub-protocol mapping value has a `{{id}}` naming no param this protocol declares |
| `PARAM_IN_SHELL` | a `{{id}}` placeholder in `command.shell` (declared or not); the message names the `$CP_PARAM_<ID>` form |
| `SUBPROTOCOL_PARAM_INVALID` | a known child's mapping names a param it does not declare, leaves one unmapped, or maps a literal that fails the child's pattern (templated values are checked at run start) |

## Run parameters

A protocol declares `params`; `start_run` / `POST /api/runs` supply `params: {<id>: <string>}`. Values are validated (`checkParams` in `src/params.js`) and immutable: `PATCH /api/runs/:id` refuses a `params` key.

- **Match rule:** a value must match its declared `pattern` in full (`compilePattern`: the pattern is compiled alone, then wrapped as `^(?:…)$`).
- **Placeholders:** exactly `{{<slug>}}` (`SLUG_RE`). Anything else (`{{ x }}`, `{{X}}`) is literal text. Substitution is one pass: values are not re-expanded. A placeholder naming no param of the run stays raw.
- **Template fields** (owner: `mapStepTemplates` / `mapPhaseTemplates` in `src/params.js`): phase `title`; step `title`, `dod`, `items[].text`, `decision.question`, `decision.options[].label`. Conductor messages and child-run titles embed the substituted step title. The stored definition, the run snapshot, `check.command` and the trail keep the raw text.
- **Commands:** values reach a command check only as exec `env`, never in `shell`, and no tool takes a command. `envName` maps an id to its variable: `CP_PARAM_` + the id uppercased with `-` as `_` (`ticket-id` → `CP_PARAM_TICKET_ID`). `env` is added to the exec body only when the run has params.
- **Sub-protocols:** a sub-protocol step's `params` maps each child param to a literal or a template over the parent's params, resolved by `resolveChildParams` when the child run is created. `start_run` checks the whole tree (`checkParamTree`) before creating the run; `start_step` runs the same check for the child it creates.
- **Migration:** `src/migrate.js` fills `params` on stored protocols, runs and run snapshots when the store loads.

## Artifact input

`artifacts` is an array of at most `ARTIFACTS_MAX` elements. Each element is one of:

- `{path, lines?, project?, worktree?}`:
  - `path` is relative to the project or worktree: no leading `/`, no `\`, no NUL, no `..` segment, ≤ `PATH_MAX_CHARS`;
  - `lines` is `"N"` or `"A-B"` with 1 ≤ A ≤ B, safe integers, and at most `SNAPSHOT_MAX_LINES` lines;
  - `project`/`worktree` other than the run's target are allowed only for the assigned conductor and humans (`ARTIFACT_TARGET_FORBIDDEN`).
- `{content, label?}`: `content` is non-empty and ≤ `CONTENT_ARTIFACT_MAX_CHARS`.
- The stored artifact text of one submission, content artifacts plus line snapshots, totals ≤ `ARTIFACT_TEXT_TOTAL_MAX_CHARS`. Content is checked before any read; a snapshot that crosses the budget is refused `ARTIFACT_INVALID` at its index.

Anything else → `ARTIFACT_INVALID` (details `{index, message}`).

Every file artifact is verified on the target system through cc exec, never with local file calls, so it holds for remote systems too:

- argv `["sh", "-c", READ_SCRIPT, "sh", <path>, <A or "">, <B or "">]` (`READ_SCRIPT` in `src/artifacts.js`), run in the target root, timeout `ARTIFACT_EXEC_TIMEOUT_MS`;
- the script resolves the root (`pwd -P`) and the path (`realpath -m`, following every symlink), and refuses unless the resolved path lies under the resolved root and is a readable regular file;
- with `lines` it prints them with `sed -n A,Bp`.

The target system needs a POSIX `sh` and a `realpath` that supports `-m` (GNU coreutils). Containment is realpath-based: a hard link inside the root to a file outside it, and a file swapped between the check and the read, are not detected (README → Known limitations).

A refusal is `ARTIFACT_UNREADABLE` with `details.reason`:

| Reason | When |
|---|---|
| `the path resolves outside the project/worktree root` | a symlink (file or directory) leads out of the root |
| `not a regular file (missing, a directory or a special file)` | nothing there, or not a file |
| `the file is not readable` | no read permission |
| `the target root cannot be resolved` / `the path cannot be resolved` / `the file cannot be read` | the script failed at that stage |
| `the read ended without an exit code (killed by a signal)` | cc answered 200 without an integer exit code |
| `<cc code>: <cc error>` | cc refused the exec (for example `PROJECT_UNKNOWN`); `details.code` is the cc code |

An empty line range (past the end of the file) is also `ARTIFACT_UNREADABLE`. A line snapshot is clipped to `SNAPSHOT_MAX_BYTES` (`truncated:true`).

## cc routes used

| Route | Env var | Use |
|---|---|---|
| `POST $CONDUCTOR_URL/api/exec` | `CONDUCTOR_URL` | Command checks (`shell`, `env` (the run's params, only when it has any), `timeoutMs`, `maxOutputBytes: COMMAND_MAX_OUTPUT_BYTES`; fetch deadline `timeoutMs + EXEC_FETCH_SLACK_MS`) and artifact reads (`argv`, `maxOutputBytes: ARTIFACT_EXEC_MAX_OUTPUT_BYTES`) |
| `POST $CONDUCTOR_MCP_URL/tools/send_prompt` | `CONDUCTOR_MCP_URL` | Conductor messages `{sessionId, text}`. Delivered = HTTP 200 with no `ok:false`, `code` or `error`. |
| `GET $CONDUCTOR_URL/api/instances` | `CONDUCTOR_URL` | `/api/conductors`: rows with `project === ".conduct"` whose `status` is not `exited` or `crashed` |

Short cc calls time out after `CC_TIMEOUT_MS`. An unreachable cc is `CONDUCTOR_UNAVAILABLE`.

## Environment read

| Var | Use |
|---|---|
| `CONDUCTOR_PLUGIN_DATA_DIR` | data dir (required: the backend refuses to start without it) |
| `PORT` | listen port (default 7140; host `127.0.0.1`) |
| `CONDUCTOR_URL`, `CONDUCTOR_MCP_URL` | cc base URLs, read at call time |
