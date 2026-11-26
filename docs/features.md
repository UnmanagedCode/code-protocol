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
- Quorum: only workers attest (`NOT_WORKER`). The submitter cannot attest (`SUBMITTER_CANNOT_ATTEST`), and each worker attests once (`ALREADY_ATTESTED`). Only the first M verdicts count. The assigned conductor may still reject a quorum submission.
- If a quorum is met while the step's phase is locked or a dependency is open, the step completes automatically once the gate clears.
- A command pass recorded while the gate is closed does not complete the step. Run the check again once the gate clears.

## Reopen

- `reopen_step` (assigned conductor) or HTTP `…/reopen` (human) moves a **done** step back to `in-progress`. The reason and the old sign-off go into the trail.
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
  - With `lines` (`"N"` or `"A-B"`), the referenced lines are snapshotted onto the submission, so accepted evidence stays readable after the file changes.
  - There is no commit pinning. To record a sha, write it in the proof text.
- **Content artifact** `{content, label?}`: the text is stored on the step.
- Target of a file artifact:
  - If the artifact names a project, that project is used, and only the worktree the artifact names (none if it names none).
  - Otherwise the run's project and worktree are used.
  - With no project at all, the submission is refused with `TARGET_MISSING`.

## Command checks

- The command, its project/worktree and its timeout come only from the protocol definition the run snapshotted. Callers cannot pass a command.
- Target: the step's `command.project` (and only its own `command.worktree`). Otherwise the run's project and worktree, with `command.worktree` overriding the run's worktree.
- The check runs through cc's `POST /api/exec`, so it also works for projects on remote systems.
- `run_check` waits up to `CHECK_WAIT_MS` for the result. If the check is still running after that, the tool returns `check.status: "running"`, and the result is messaged to the assigned conductor when it finishes. An HTTP-started check always reports by message.
- Stored output is the last `OUTPUT_TAIL_BYTES` of stdout and of stderr, with the full byte counts and a `truncated` flag. If the output passes `COMMAND_MAX_OUTPUT_BYTES`, cc kills the command and returns nothing, and the check fails with `EXEC_OUTPUT_TOO_LARGE`.
- A check that was running when the plugin stopped becomes `failed` with code `INTERRUPTED` on the next start.

## Conductor messages

The plugin messages the run tree's assigned conductor through cc's `send_prompt`:

- when a human signs off a step:
  `[code-protocol] A human signed off step "<title>" in run "<title>" (<runId>)[; the run is now done]. Read it with code-protocol__get_run.`
- when a command check's result was not returned to an MCP caller:
  `[code-protocol] Command check "<title>" in run "<title>" (<runId>) passed|failed (exit <n>|<code>). Read it with code-protocol__get_run.`

Rules for these messages:

- They never include proof text.
- Messages are persisted in an outbox and survive restarts.
- If the run has no conductor, the message waits without using up attempts. It is delivered when someone claims or assigns the run.
- A refused send is retried every `NOTIFY_RETRY_MS`. After `NOTIFY_MAX_ATTEMPTS` it is dropped, with a `notify-failed` entry in the step's trail.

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
code-protocol__get_run {runId, stepId: "impl"}              # full proof trail of one step
```

## Plugin page

`ui/index.html` is a placeholder page titled "Code Protocol". Until the definition editor and run tracker exist, it points to the MCP tools and the HTTP API.
