# Features

The wire contract (arguments, results, refusal codes) is in [protocol.md](protocol.md). The internals are in [architecture.md](architecture.md).

## Concepts

| Term | Meaning |
|---|---|
| Protocol | A reusable definition of done. It is stored globally (not per project) and edited by humans. It is made of ordered phases. |
| Phase | An ordered group of steps. |
| Step | One unit of done. It has a title, a definition of done (`dod`), a type, and optional dependencies on steps in the same phase. |
| Run | One instance of a protocol. It snapshots the protocol, and every protocol reachable through sub-protocol steps, at start. Later edits and deletions never alter it. |
| Proof | The freeform text every completion carries, plus optional artifacts. |
| Assigned conductor | The one conductor session that accepts proof for a run tree. |
| Trail | The append-only history of a step: every start, submission, acceptance, rejection, attestation, check, reopen and failed message. |

## Gating

- **Phase lock.** A phase is locked while any step of an earlier phase is not done. An open step in a locked phase reads `locked` and cannot start.
- **Dependencies.** A step may depend on steps in its own phase. It can be started and proof can be submitted early, but completion is refused (`DEPS_INCOMPLETE`) until every dependency is done. The editor refuses dependency cycles, cross-phase dependencies and unknown or self dependencies when the protocol is saved.
- A phase is complete when all its steps are done. A run is done when every phase is complete, and its `completedAt` is then set.
- **Work kept under a re-lock.** Submitting, rejecting, attesting and accepting checklist items are all allowed in a re-locked phase. Only completion is blocked.
- Gating is advisory. It governs this plugin's own state and never blocks cc's spawn or merge tools.

## Step lifecycle

`locked → open → in-progress → proof-submitted → done`. A rejection moves `proof-submitted → in-progress`, with the reason recorded in the trail.

| Type | How it is proved | Who completes it |
|---|---|---|
| freeform | `submit_proof` | The assigned conductor accepts with `review_proof`. It may also submit and accept in one act with `accept:true`. |
| checklist | Each item: `submit_proof {itemId}`, then the conductor accepts or rejects it. When every item is accepted, a final summary is submitted with `submit_proof` and no `itemId`. | The conductor, per item and for the final summary. The final summary is refused (`CHECKLIST_INCOMPLETE`) until every item is accepted. |
| human | A human signs off in the plugin page (HTTP `…/signoff`). Every MCP proof tool refuses with `HUMAN_ONLY`. | A human. The assigned conductor is then messaged. |
| command | `run_check` (MCP) or HTTP `…/check` runs the step's stored command. | Self-verifying. Exit 0 completes the step, and the exit code, output tails and duration are stored as proof. |
| quorum | One `submit_proof` with no `accept`, then distinct workers `attest` (`approve` / `object`). | Plugin-derived. N approvals complete the step. Once objections exceed M − N, the submission is auto-rejected. |
| subprotocol | `start_step` creates the child run. | Plugin-derived. The step completes when the child run is done. |

### Sign-off rules

- A worker may submit proof but can never accept it, neither its own nor another worker's (`NOT_ASSIGNED_CONDUCTOR`).
- Only the run's assigned conductor accepts or rejects conductor-reviewed proof: freeform steps, checklist items and checklist final summaries.
- The assigned conductor is the only party that can sign off proof it supplied itself (`submit_proof {accept:true}`).
- Quorum: only workers attest (`NOT_WORKER`). The submitter cannot attest (`SUBMITTER_CANNOT_ATTEST`), and each worker attests once (`ALREADY_ATTESTED`). Once M verdicts are in, further attestations are refused (`QUORUM_CLOSED`). The assigned conductor may still reject a quorum submission.
- If a quorum is met while the step's phase is locked or a dependency is open, the step completes automatically once the gate clears.
- A command pass recorded while the gate is closed does not complete the step. Run the check again once the gate clears.

## Reopen

- `reopen_step` (assigned conductor) or HTTP `…/reopen` (human) moves a **done** step back to `in-progress`. The reason and a summary of the old sign-off go into the trail, and the full sign-off is kept as the step's `lastCleared`.
- **Cascade:** every done step in the same phase that transitively depends on the reopened step reopens too, with reason `dependency <id> reopened`. Other steps are untouched.
- **Later phases re-lock.** Their done steps stay done. Their open steps cannot start, and their pending work cannot complete until the gate is satisfied again.
- The run returns to `active` and `completedAt` is cleared.
- **Checklist items:** reopening with `itemId` moves an accepted item back to `open` and clears a pending final summary. If the step was done, the step reopens (with the cascade). Reopening the whole checklist step keeps its item acceptances.
- **Sub-protocol steps** cannot be reopened directly (`DERIVED_STEP`). Reopen a step inside the child run instead. The child returns to active, and that reopens the parent's sub-protocol step and its dependents.

## Sub-protocols

- A sub-protocol step names a protocol. Starting the step creates a **child run** from the parent run's snapshot. The protocol store is not read again.
- The child run inherits the parent's project and worktree and links back through `parent {runId, stepId}`.
- The child's gating is independent. When the child run is done, the parent step is done.
- One conductor is assigned per run tree. Assignment is stored on the root run, and claiming or assigning any run in the tree assigns the whole tree.
- A child run cannot be deleted on its own (`CHILD_RUN`). Deleting the root run deletes the whole tree.

## Proof and artifacts

- Proof text is always required.
- Artifacts are optional. A step with `artifactsRequired` refuses any proof without at least one artifact (`ARTIFACTS_REQUIRED`). The flag is allowed on freeform, checklist, quorum and human steps.
- **File artifact** `{path, lines?, project?, worktree?}`: `path` is relative to the project or worktree. It is checked through cc exec when submitted.
  - The path is resolved on the target system with every symlink followed; it must stay inside the project/worktree root and be a regular file (`ARTIFACT_UNREADABLE` otherwise, with the reason).
  - With `lines` (`"N"` or `"A-B"`), the referenced lines are snapshotted onto the submission, so accepted evidence stays readable after the file changes.
  - There is no commit pinning. To record a sha, write it in the proof text.
- **Content artifact** `{content, label?}`: the text is stored on the step. One submission's stored artifact text, content artifacts and line snapshots together, shares a budget (`ARTIFACT_TEXT_TOTAL_MAX_CHARS`).
- Target of a file artifact:
  - If the artifact names a project, that project is used, and only the worktree the artifact names (none if it names none).
  - Otherwise the run's project and worktree are used.
  - With no project at all, the submission is refused with `TARGET_MISSING`.
  - Only the assigned conductor and humans may point an artifact at a project/worktree other than the run's. A worker doing so is refused `ARTIFACT_TARGET_FORBIDDEN`.

## Command checks

- The command text and its timeout come only from the protocol definition the run snapshotted. No MCP tool or route takes a command. A human can still author a protocol with any command through the HTTP API (see README → Known limitations).
- Target: a step with its own `command.project` runs there (worktree: only its own `command.worktree`). A step without one runs in the run's **current** project and worktree, with `command.worktree` overriding the worktree. A human can change the run's target at any time with `PATCH /api/runs/:id`, so the target is read when the check starts, not from the snapshot.
- The check runs through cc's `POST /api/exec`, so it also works for projects on remote systems.
- `run_check` waits up to `CHECK_WAIT_MS` for the result. If the check is still running after that, the tool returns `check.status: "running"`, and the result is messaged to the assigned conductor when it finishes. An HTTP-started check always reports by message.
- Stored output is the last `OUTPUT_TAIL_BYTES` of stdout and of stderr, with the full byte counts and a `truncated` flag. If the output passes `COMMAND_MAX_OUTPUT_BYTES`, cc kills the command and returns nothing, and the check fails with `EXEC_OUTPUT_TOO_LARGE`.
- Only the latest check of a step keeps its output tails; earlier checks in the trail keep exit code, code, timing and byte counts.
- A command that ends without an exit code (killed by a signal) fails with code `EXEC_NO_EXIT_CODE`.
- A check that was running when the plugin stopped becomes `failed` with code `INTERRUPTED` on the next start.

## Conductor messages

The plugin messages the run tree's assigned conductor through cc's `send_prompt`:

- when a human signs off a step:
  `[code-protocol] A human signed off step "<title>" in run "<title>" (<runId>)[; the run is now done]. Read it with code-protocol__get_run.`
- when a command check's result was not returned to an MCP caller:
  `[code-protocol] Command check "<title>" in run "<title>" (<runId>) passed|failed (exit <n>|<code>). Read it with code-protocol__get_run.`

Rules for these messages:

- They never include proof text.
- Titles are flattened before they are embedded: invisible format characters (bidi overrides, zero-width characters, BOM) are removed, control characters, newlines and U+2028/U+2029 become spaces, whitespace collapses, `"`/`＂` become `'`, `[`/`［` and `]`/`］` become `(` and `)`, and each title is cut to `MESSAGE_TITLE_MAX_CHARS` code points without splitting a character (`messageTitle` in `src/sanitize.js`). A title cannot break out of its quotes or pose as a second `[code-protocol]` message.
- Messages are persisted in an outbox and survive restarts.
- At most one message per run is pending. A newer message replaces it, inherits its retry count, and adds `(N earlier code-protocol updates on this run were folded into this message.)`. A message already being sent is never replaced: an update during the send is queued on its own and, if that send fails, absorbs the failed message.
- If the run has no conductor, the message waits without using up attempts. It is delivered when someone claims or assigns the run. After `NOTIFY_UNASSIGNED_TTL_MS` without a conductor it is dropped, with a `notify-failed` entry in the step's trail.
- A refused send is retried every `NOTIFY_RETRY_MS`. After `NOTIFY_MAX_ATTEMPTS` it is dropped, with a `notify-failed` entry in the step's trail.
- `conductorSessionId` is not checked against live sessions; a message to an id that is not a live session fails and is retried like any refused send.

## Using the MCP tools (conductor walk-through)

```text
code-protocol__list_protocols {}
code-protocol__start_run {protocolId: "p-…", project: "my-app", worktree: "feature-x"}
code-protocol__get_run {runId: "r-…"}                       # phases locked/active/complete, step status
code-protocol__submit_proof {runId, stepId: "design", proof: "…", accept: true}   # conductor's own proof, signed off
# a worker:      code-protocol__submit_proof {runId, stepId: "impl", proof: "…", artifacts: [{path: "src/x.ts", lines: "10-40"}]}
code-protocol__review_proof {runId, stepId: "impl", verdict: "reject", reason: "missing tests"}
code-protocol__run_check {runId, stepId: "tests"}           # exit 0 completes the step
# workers:       code-protocol__attest {runId, stepId: "review", verdict: "approve"}
code-protocol__reopen_step {runId, stepId: "impl", reason: "regression"}
code-protocol__get_run {runId, stepId: "impl"}              # one step: current and last cleared proof in full, then its trail
```

Text replies, and refusal messages in either format, have control characters (ANSI escapes included), invisible Unicode format characters and line/paragraph separators removed, keeping newline and tab, so stored proof, command output or a crafted id cannot drive the reader's terminal or hide text. json success replies return stored text unchanged.

## Trails

- A step's trail holds its latest `TRAIL_MAX_ENTRIES` entries; older ones are dropped and counted in `trailDropped`.
- Trail entries carry a summary of any proof: a proof preview, the proof length, and the artifact count, kinds, paths and sizes.
- Stored in full (proof text, content artifacts and line snapshots):
  - the step's current pending `submission` and current `signoff`;
  - each checklist item's current `submission`, pending or accepted;
  - `lastCleared`, on the step and on each checklist item: the most recently cleared submission or sign-off, as `{event: reopened|rejected|quorum-failed, at, by, submission}`. A reopen, a rejection (step or item), a quorum auto-reject and an item reopen that clears a pending final summary all set it; each new clear replaces the previous copy.
- Proof cleared before the latest clear survives only as trail summaries. A check result inside `lastCleared` loses its output tails once a newer check of the step finishes (only the latest check keeps output).

## Plugin page

The page is titled "Code Protocol" and has two sections, **Protocols** and **Runs**. Technical detail: [frontend.md](frontend.md).

### Definition editor

- The list shows each protocol's name, description, phase and step counts, revision and update time. "New protocol" opens the editor.
- Phases are columns and steps are cards. Each card shows its title, type and id, and a "depends on" line. An arrow joins a step to the step it depends on, inside a phase. Phases and steps can be added, removed and reordered, and a step can move to another phase (which clears its dependencies).
- The step form edits the id (renaming updates every dependency), title, definition of done, type, the type's own fields (checklist items, command shell with optional project, worktree and timeout in seconds, quorum counts, sub-protocol choice), "artifacts required" where the type allows it, and dependencies.
- Save sends the revision it loaded. If someone else saved first, the page keeps your edits, shows the new revision, and offers **Reload** (confirmed) or **Overwrite with my version**. If the protocol changes elsewhere while you have unsaved edits, a notice says so and nothing is replaced.
- Validation errors appear on the phase, card or field they name; the rest are listed above the board.
- Delete asks first, and names the protocols that use it when refused. Leaving with unsaved edits asks first.

### Run tracker

- The list filters by active, done or all, and shows each run's title, protocol, status, step and phase progress, conductor, target and a sub-run badge. "Start run" picks a protocol, an optional title, project and worktree, and a live conductor (or none).
- A run shows one chip per phase (locked, active or complete, with done/total) and the phases as columns of step cards. A card shows its status, a locked marker, and what it is waiting on.
- A step's panel shows the definition of done, its dependencies, and every kind of evidence as text: the pending submission, the sign-off, the last cleared proof (event, time, who), artifacts (file path, line range and snapshot, or content), each checklist item's own proof, quorum tallies and attestations, the command check (status, exit, target, stdout and stderr tails), the child run link, and the trail with a notice when older entries were dropped.
- Human actions: **sign off** a human step (proof required, optional file or content artifacts), **reopen** a done step or one accepted checklist item (reason required), **run check** on a command step, **assign** or unassign the run tree's conductor, and **start run**. Refusals show inline with their code.
- There are no accept, reject or attest controls: workers submit and conductors review through the MCP tools.
- The page updates live from the event stream, reloads after a reconnect, and says when live updates are disconnected.
