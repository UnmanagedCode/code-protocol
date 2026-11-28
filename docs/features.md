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
| Decision | A step that records one of its 2..`DECISION_OPTIONS_MAX` options, with a justification as its proof. A human decides it in the page, or a worker over MCP (`decider`). Once done it is final. |
| Parameter | A named value a protocol declares (`id`, `label`, `pattern`) and each run supplies at start. Immutable. See Run parameters. |
| Condition | `when {step, options}` on a step or a phase: it applies only when that earlier decision picked one of `options`. |
| Skipped | A step (or phase) whose decision picked another option. It never runs and counts as done. Derived from the decision, never stored. |
| Pending | An open conditional step whose decision is not made yet. It cannot start. |

## Gating

- **Phase lock.** A phase is locked while an earlier phase has a step that is not settled (done or skipped). An open step in a locked phase reads `locked` and cannot start.
- **Dependencies.** A step may depend on steps in its own phase. It can be started and proof can be submitted early, but completion is refused (`DEPS_INCOMPLETE`) until every dependency is settled (done or skipped). The editor refuses dependency cycles, cross-phase dependencies and unknown or self dependencies when the protocol is saved.
- **Conditions.** A step or phase with `when {step, options}` applies only once decision `step` is done with one of `options`:
  - before the decision is done, the step reads `pending` and cannot start (`CONDITION_PENDING`), so no work begins on a branch that may be skipped;
  - when the decision chose another option, the step reads `skipped`, refuses every action (`STEP_SKIPPED`) and counts as done for the phase lock, for dependencies on it and for run completion;
  - a phase condition applies to every step of the phase, before the step's own condition; a skipped phase reads `skipped`;
  - a condition on a decision in the same phase is an implicit dependency on it (a cycle through it is refused on save);
  - a condition on a skipped decision is skipped too, naming the root cause (the decision and option that skipped it).
- A phase is complete when all its steps are done or skipped. A run is done when every step is done or skipped, and its `completedAt` is then set.
- **Work kept under a re-lock.** Submitting, rejecting, attesting and accepting checklist items are all allowed in a re-locked phase. Only completion is blocked.
- Gating is advisory. It governs this plugin's own state and never blocks cc's spawn or merge tools.

## Step lifecycle

`locked → open → in-progress → proof-submitted → done`. A rejection moves `proof-submitted → in-progress`, with the reason recorded in the trail. A conditional step reads `pending` (open, its decision not made) or `skipped` (its decision chose another option; it stays there).

| Type | How it is proved | Who completes it |
|---|---|---|
| freeform | `submit_proof` | The assigned conductor accepts with `review_proof`. It may also submit and accept in one act with `accept:true`. |
| checklist | Each item: `submit_proof {itemId}`, then the conductor accepts or rejects it. When every item is accepted, a final summary is submitted with `submit_proof` and no `itemId`. | The conductor, per item and for the final summary. The final summary is refused (`CHECKLIST_INCOMPLETE`) until every item is accepted. |
| human | A human signs off in the plugin page (HTTP `…/signoff`). Every MCP proof tool refuses with `HUMAN_ONLY`. | A human. The assigned conductor is then messaged. |
| command | `run_check` (MCP) or HTTP `…/check` runs the step's stored command. | Self-verifying. Exit 0 completes the step, and the exit code, output tails and duration are stored as proof. |
| quorum | One `submit_proof` with no `accept`, then distinct workers `attest` (`approve` / `object`). | Plugin-derived. N approvals complete the step. Once objections exceed M − N, the submission is auto-rejected. |
| subprotocol | `start_step` creates the child run. | Plugin-derived. The step completes when the child run is done. |
| decision | `decider: human`: a human picks an option and writes why in the page (HTTP `…/signoff {proof, option}`); every MCP proof tool refuses `HUMAN_ONLY`. `decider: worker`: `submit_proof {option, proof}`. | Human: the human, and the conductor is messaged. Worker: the assigned conductor reviews with `review_proof` (or submits with `accept:true`). A rejection clears the choice; a resubmit may pick another option. Done is final. |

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
- **Decisions are final.** Reopening a done decision is refused (`DECISION_FINAL`), and a cascade stops at a decision: it neither reopens the decision nor passes through it to the decision's dependents. A child run's reopen propagating into its parent stops there too. Steps on the chosen branch reopen normally.
- **Skipped steps** cannot be reopened (`STEP_SKIPPED`).
- A done decision in a re-locked phase stays done, and its branches keep their skipped or applying state.
- **Sub-protocol steps** cannot be reopened directly (`DERIVED_STEP`). Reopen a step inside the child run instead. The child returns to active, and that reopens the parent's sub-protocol step and its dependents.

## Sub-protocols

- A sub-protocol step names a protocol. Starting the step creates a **child run** from the parent run's snapshot. The protocol store is not read again.
- The child run inherits the parent's project and worktree and links back through `parent {runId, stepId}`.
- The child's gating is independent. When the child run is done, the parent step is done.
- One conductor is assigned per run tree. Assignment is stored on the root run, and claiming or assigning any run in the tree assigns the whole tree.
- A child run cannot be deleted on its own (`CHILD_RUN`). Deleting the root run deletes the whole tree.
- **Params into the child:** when the child protocol declares params, the step maps every one explicitly (`params`: a literal, or `{{id}}` of the parent's params). A mapping that names an undeclared child param, leaves one out, or maps a literal failing the child's pattern is refused when the protocol is saved. `start_run` checks every templated mapping in the whole sub-protocol tree before the run exists (`details.via` names the failing step chain), and `start_step` checks again when it creates the child.

## Run parameters

- **Declare:** a protocol lists `params`, each `{id, label, pattern}`. A supplied value must match the pattern in full.
- **Supply:** `start_run` (MCP) and `POST /api/runs` take `params: {<id>: value}`, every declared param, nothing else. A refusal names the param and the reason; no run is created. Values cannot change after start.
- **Commands:** a command check receives the values as environment variables, `$CP_PARAM_<ID>` (`ticket-id` → `$CP_PARAM_TICKET_ID`), and nowhere else. They are never put into the command text, so a value is data whatever it contains. A `{{id}}` placeholder inside `command.shell` is refused when the protocol is saved.
- **Display text:** `{{id}}` in a phase title, step title, definition of done, checklist item, decision question or option label is replaced by the run's value wherever the run is shown (MCP, the page) and in conductor messages and child-run titles. A placeholder naming no declared param is refused when the protocol is saved.
- **Definitions render raw:** `describe_protocol`, the protocol editor, the run's stored definition snapshot and a check's recorded command keep the `{{id}}` text.

## Decisions and conditions

How a condition combines with each step type and rule:

| Case | Behaviour |
|---|---|
| Conditional sub-protocol step, pending or skipped | `start_step` refuses (`CONDITION_PENDING` / `STEP_SKIPPED`); no child run is ever created for a skipped one. |
| Conditional sub-protocol step, applying | As usual. A child run's reopen propagates into the parent and the cascade stops at a parent decision. Decisions inside a child protocol are local to the child run. |
| Conditional quorum step, pending or skipped | `submit_proof` refuses; `attest` refuses `NO_PENDING_PROOF`. |
| Conditional quorum step, applying | Normal N-of-M. |
| Conditional command step | `run_check` refuses `STEP_SKIPPED` / `CONDITION_PENDING` (before `PHASE_LOCKED`). |
| Dependency on a skipped step | Satisfied: it counts as done. |
| Dependency on a pending conditional step | Unsatisfied until that step is done or becomes skipped. |
| Conditional decision step (nesting) | If it is skipped, every step conditioned on it is skipped too, with the root cause (e.g. "D1 chose b"). |
| Phase `when` and step `when` together | Both must hold; the phase's condition is evaluated first. |

- A condition names a decision that comes earlier: in an earlier phase, or (for a step) earlier in its own phase. A phase condition names a decision in an earlier phase. Anything else is refused on save (`CONDITION_FORWARD`, `CONDITION_UNKNOWN`, `CONDITION_NOT_DECISION`, `CONDITION_OPTION_UNKNOWN`).
- The choice is stored on the decision's submission as `option` and carried into its sign-off (and into `lastCleared` on a rejection).

## Proof and artifacts

- Proof text is always required.
- Artifacts are optional. A step with `artifactsRequired` refuses any proof without at least one artifact (`ARTIFACTS_REQUIRED`). The flag is allowed on freeform, checklist, quorum, human and decision steps.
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

- The command text and its timeout come only from the protocol definition the run snapshotted. No MCP tool or route takes a command. The run's parameters reach the command only as `$CP_PARAM_<ID>` environment variables. A human can still author a protocol with any command through the HTTP API (see README → Known limitations).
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
- when a human records a decision:
  `[code-protocol] A human decided "<step title>" in run "<title>" (<runId>): "<option label>"[; the run is now done]. Read it with code-protocol__get_run.`
- when a command check's result was not returned to an MCP caller:
  `[code-protocol] Command check "<title>" in run "<title>" (<runId>) passed|failed (exit <n>|<code>). Read it with code-protocol__get_run.`

Rules for these messages:

- They never include proof text.
- Titles and option labels are flattened before they are embedded: invisible format characters (bidi overrides, zero-width characters, BOM) are removed, control characters, newlines and U+2028/U+2029 become spaces, whitespace collapses, `"`/`＂` become `'`, `[`/`［` and `]`/`］` become `(` and `)`, and each title is cut to `MESSAGE_TITLE_MAX_CHARS` code points without splitting a character (`messageTitle` in `src/sanitize.js`). A title cannot break out of its quotes or pose as a second `[code-protocol]` message.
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
# a worker-decided decision: the worker proposes, the conductor reviews
# a worker:      code-protocol__submit_proof {runId, stepId: "channel", option: "beta", proof: "beta reaches more users"}
code-protocol__review_proof {runId, stepId: "channel", verdict: "accept"}   # steps on other options now read skipped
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

The phase board fills the page below the header and scrolls on its own in both directions, so its horizontal scrollbar stays at the bottom edge; on wide screens the step panel beside it scrolls on its own.

### Definition editor

- The list shows each protocol's name, description, phase and step counts, revision and update time. "New protocol" opens the editor.
- Phases are columns and steps are cards. Each card shows its title, type and id, a "depends on" line, its condition (`when <decision> = <options>`) and, for a decision, its options. An arrow joins a step to the step it depends on, inside a phase. Phases and steps can be added, removed and reordered, and a step can move to another phase (which clears its dependencies).
- **Branch columns.** Under each decision its options are columns, side by side. A step conditioned on one option sits in that column; one on several options spans their columns (the columns are reordered so they are adjacent). A nested decision's branches sit under it, in its columns. Steps conditioned on an earlier phase's decision sit in a block headed "Branches of <decision>". Each column ends in an **Add step** button ("Add step to <option>") that adds a step on that option. The move buttons move a step among the steps of its own branch (never above its decision), and a decision moves together with its branches.
- If no column order can keep every multi-option step's options side by side, the branch is shown as a list, each card noting its options, under a warning naming those steps. Saving is not refused for it.
- A phase whose earlier phases hold a decision has an **Applies** control: "Always", or "when <decision>" with the options it applies on.
- The step form edits the id (renaming updates every dependency and condition), title, definition of done, type, the type's own fields (checklist items, command shell with optional project, worktree and timeout in seconds, quorum counts, sub-protocol choice, a decision's question, who decides, and its options with id and label), "artifacts required" where the type allows it, the **Condition** (a decision that comes before the step, and the options it applies on), and dependencies. Removing a decision, one of its options, or changing its type drops the conditions that named it.
- Save sends the revision it loaded. If someone else saved first, the page keeps your edits, shows the new revision, and offers **Reload** (confirmed) or **Overwrite with my version**. If the protocol changes elsewhere while you have unsaved edits, a notice says so and nothing is replaced.
- A **Parameters** section above the board edits the protocol's params (id, label, pattern; add and remove). A sub-protocol step shows one input per param of the chosen protocol, labelled `<label> (<id>)` with its pattern, taking a literal or `{{id}}`; changing the sub-protocol clears the mapping.
- Validation errors appear on the phase, card or field they name (a param's on its row); the rest are listed above the board.
- A protocol stored with `{{x}}` text that no param declares keeps working, and its runs show `{{x}}` as written, but saving it is refused until the text or the params are fixed.
- Delete asks first, and names the protocols that use it when refused. Leaving with unsaved edits asks first.

### Run tracker

- The list filters by active, done or all, and shows each run's title, protocol, status, step and phase progress, conductor, target and a sub-run badge. "Start run" picks a protocol, then asks for each of its params (label, id and pattern shown; a refusal of one shows at its field), an optional title, project and worktree, and a live conductor (or none). A run's header lists its parameters as label, id and value.
- A run shows one chip per phase (locked, active, complete or skipped, with done-or-skipped/total) and the phases as columns of step cards, laid out in the same branch columns as the editor. A card shows its status, a locked marker, and what it is waiting on.
- Branches: before a decision is made its columns and their steps read pending ("waiting on decision: <decision>"). Afterwards the chosen column is marked chosen, and the other columns, their steps and any phase on another option are greyed with "not applicable: <decision> chose <option>". The header counts skipped steps (`… · N skipped`).
- A step's panel shows the definition of done, its dependencies, and every kind of evidence as text: the pending submission, the sign-off, the last cleared proof (event, time, who), artifacts (file path, line range and snapshot, or content), each checklist item's own proof, quorum tallies and attestations, the command check (status, exit, target, stdout and stderr tails), the child run link, and the trail with a notice when older entries were dropped.
- A decision's panel shows its question, who decides it, its options with the chosen one marked, and a pending proposal's choice.
- Human actions: **sign off** a human step (proof required, optional file or content artifacts), **record a decision** decided by a human (a choice and a reason required, optional artifacts), **reopen** a done step or one accepted checklist item (reason required), **run check** on a command step, **assign** or unassign the run tree's conductor, and **start run**. A done decision offers no reopen ("Decisions are final."), and a skipped or pending step offers no action. Refusals show inline with their code.
- There are no accept, reject or attest controls: workers submit and conductors review through the MCP tools.
- The page updates live from the event stream, reloads after a reconnect, and says when live updates are disconnected.
