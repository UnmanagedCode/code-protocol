# Frontend

The plugin page: a definition editor and a run tracker. User-facing behaviour is in [features.md](features.md#plugin-page); the HTTP API it calls is in [protocol.md](protocol.md#http-api).

## Stack and build

- React 19, TypeScript, Vite, Tailwind v4, under `frontend/`. All are devDependencies; `express` stays the only runtime dependency.
- `npm install` runs `prepare` (`vite build --config frontend/vite.config.ts`) and writes `frontend/dist`, which is git-ignored. `server.js` serves it.
- With devDependencies skipped (`NODE_ENV=production`, `npm_config_omit=dev`) there is no build, and the page answers a plain-text 503.
- `npm run dev` runs Vite with `/api` proxied to `PLUGIN_BACKEND` (default `http://127.0.0.1:7140`, a standalone `npm start`).

## Layout

```
frontend/
  index.html          head order: ../../pluginBridge.js, ../../pluginTheme.css, theme-init.js, viewport, title, module
  public/theme-init.js  standalone dark-mode follow; embedded, the bridge owns the theme
  src/
    App.tsx           header (the one h1, section nav), route switch, StatusLine
    lib/              pure modules, relative `.ts` imports only (node:test imports them)
    hooks/            useRoute, useResource, useLiveEvents
    components/ui/    button, badge, input, textarea, label, native-select, alert, dialog (native <dialog>)
    components/       StatusLine, ErrorNotice, ConfirmDialog, Field, BoardLayout (phase board + step panel, shared by editor and run view)
    components/branch/  BranchView (BlockList: a phase's blocks, branches as column grids), layoutClasses (literal grid and width classes)
    components/editor/  ProtocolList, ProtocolEditor, ParamsFields (the Parameters section, between the header row and the alerts, `shrink-0` so the board height chain holds), PhaseBoard, PhaseColumn, StepCard, DependencyArrows, StepForm, ConditionFields, typeFields/ (… DecisionFields; SubprotocolFields also edits the child-param mapping)
    components/runs/    RunList, StartRunDialog, RunView (RunDetail), RunPhaseColumn, PhaseProgress, RunStepCard, StepPanel, SubmissionView, ArtifactList, CheckResultView, QuorumView, ChecklistItems, TrailList, SignoffForm, ReopenForm, AssignConductor
    security/renderAsText.test.tsx
    test/             setup, fake EventSource and ResizeObserver, fetch stub, fixtures
```

`lib/` modules:

| Module | Owns |
|---|---|
| `api.ts` | `api()` and `send()`; `ApiError {status, code, details, body}`; throws on a root-relative path; status 0 is a network failure |
| `endpoints.ts` | every API path, the single home of route names |
| `types.ts` | TypeScript mirror of the views in protocol.md |
| `route.ts` | query routes, `navigate`, `go`, the leave guard |
| `sse.ts` | the shared `EventSource`, backoff, reconnect, connection state |
| `draft.ts` | editor model and its pure operations (conditions, decision options and params: `addParam`, `setParam`, `removeParam`; setting a step's `protocolId` clears its `params` mapping), `toBody`, `fromProtocol` |
| `branchLayout.ts` | `layoutPhase`: where every step of a phase sits in branch columns (shared by the editor and the run view); `columnOrder` |
| `slug.ts` | ids matching `SLUG_RE` |
| `stepTypes.ts` | `STEP_TYPE_INFO`: label, whether `artifactsRequired` is allowed, the type's field, its blank; `DECIDER_LABELS` |
| `validationErrors.ts` | places `DEFINITION_INVALID` errors on a phase, step or field (`forParam(i, field?)` for `params[i]…`, kept out of `general`) |
| `arrows.ts` | dependency-arrow geometry |
| `artifactsInput.ts` | sign-off artifact rows → API input |
| `statusStyle.ts` | status → badge variant |
| `format.ts` | actor, time, byte and target text; `stepCount` and `phaseCount` (`<done>/<total> …[ · <n> skipped]`) |

## Routes

Routes live in the query string and change with `history.replaceState` only (plus a `popstate` listener): the page is embedded in cc, so a history entry would be the host's. The code never uses `pushState`, `location.hash` or `window.parent`.

| Query | View |
|---|---|
| `?view=protocols` (default) | protocol list |
| `?view=protocol&id=p-…` or `&id=new` | definition editor |
| `?view=runs&status=active\|done\|all` | run list |
| `?view=run&id=r-…[&step=<stepId>]` | run tracker, optionally with a step open |

`go()` is for navigation the user starts: it asks the leave guard (an editor with unsaved edits) first. `navigate()` is unguarded.

## Data flow

- `useResource(path)` is the only fetch-into-state path. It keeps the last good data while reloading, drops a response that a later request superseded, and reloads after the stream reconnects. After a mutation a view calls `reload()`; it does not patch state from the response.
- `sse.ts` keeps one `EventSource` on `api/events`. Events are unnamed `data:` frames `{type, id, deleted?}`. A CLOSED source reopens after 1 s, doubling to 30 s (`RETRY_MS`, `RETRY_MAX_MS`). `StatusLine` shows "Live updates disconnected — retrying" while it is in error.
- Reload rules: the lists reload on any event of their type; the run view reloads for its own run, its parent, or a child run it started; the editor reloads its protocol always but replaces the draft only when it is clean.

## Editor model

- `Draft = {name, description, params, phases}`. `baseline` is the server copy it came from, with its revision. `dirty` is `toBody(draft) ≠ toBody(baseline)`.
- A reload replaces the draft only when clean, or when the editor just saved or was told to discard. Otherwise the view shows "This protocol changed elsewhere (now revision N)" and keeps the edits.
- Save sends `revision` of the baseline. On `REVISION_CONFLICT` it shows the conflict and sends nothing more until "Overwrite with my version" (a PUT with `details.revision`) or "Reload" (confirmed discard).
- `draft.ts` operations are pure. They keep the structure the validator checks cheaply: no dangling, self or cross-phase dependency, the type's field matches the type, and no condition names a step that is not a decision or an option it lacks (`pruneConditions`, run by `removeStep`, `removePhase`, `setStepType` and `removeOption`; `renameStepId` and an option id rename rewrite the conditions). Everything else, a condition naming a later decision included, is the server's validator.
- **Unit moves.** `moveStep` swaps a step's unit (the step, plus for a decision every later same-phase step transitively conditioned on it) with the previous or next unit of the same container (the decision its condition names, or the top level). A step never moves above its own decision; `canMoveStep` drives the arrows. In a phase without conditions this is a plain swap.
- `addStepToBranch` adds a freeform step conditioned on one option, after the decision's last branch step (at the end of the phase for an earlier phase's decision). `decisionsBefore` lists the decisions a condition may name (both condition controls use it).
- Reload adoption: a fetched copy replaces the draft only while the draft is clean. A save moves the baseline to the PUT response's copy and keeps any edit made while it was in flight (a `generation` counter bumped by every edit tells whether the draft changed). "Discard" is an explicit adoption of `useResource`'s `reload()` result, which resolves with the loaded data (undefined on failure).
- Arrow geometry (`arrowPaths` in `lib/arrows.ts`, drawn by `DependencyArrows`). It recomputes in a layout effect and on a `ResizeObserver` of the column's list container (`relative`, right gutter `pr-8`). Each arrow runs from the dependency's right-edge midpoint to the dependent's.
  - Obstacles: cards are measured through `[data-step-id]`; everything else an arrow must not cross is marked `data-arrow-obstacle` (branch column headers and footers, the conflict warning, the "Branches of" and "on <options>" lines, step move controls). An unmarked element inside the list is invisible to the router.
  - Two cards with the same right edge and nothing in between get a curve bowing into the gutter, with `BOW_STEP` more bow per overlapping span, compressed into `[GUTTER_BOW, MAX_BOW]` so a heavy fan-in stays inside the `pr-8` gutter.
  - Otherwise the arrow is routed orthogonally around every card and obstacle, its own two cards included, so it meets them only at their right-edge midpoints. The router generates a vertical beside both cards, Zs through channels between rows, and detours through the gutter, each in a lane of the gap it runs in (`LANES`: offsets inside the `gap-2` gap between cards, grid cells, rows and controls; gutter lanes `MIN_SEPARATION` apart), and draws the cheapest of the generated candidates.
  - Sharing: a segment within `MIN_SEPARATION` of an overlapping parallel segment of an arrow with no card in common costs `SHARE_PENALTY`, so unrelated arrows stay apart when a lane is free. Arrows sharing a card are not penalized, so their stubs and drops at that common anchor may coincide (a trunk).
  - Fallback: when no candidate is clear, or past `MAX_ROUTED` routed arrows in one phase, the plain curve is drawn instead, and it may cross cards.
  - Cost: the candidates per arrow are bounded (`CHANNELS_PER_DROP`, `LEGS_PER_SIDE`), lookups over the boxes are computed once per call, and placed segments are indexed, so a phase stays fast at any size the validator allows (pinned in `lib/arrows.test.ts`).

## Layout rules

- **Branch columns** (`branchLayout.ts`, rendered by `components/branch/BranchView.tsx`):
  - A step's container is the decision its `when` names, if that decision comes earlier and has one of the named options; otherwise the step is full width (the server reports the bad condition on save).
  - Every decision of the phase gets a branch block right after its card, in its own container and columns, even with no steps. A decision from an earlier phase gets a block (`foreign`, headed "Branches of <decision>") when a step here sits in it, nested under its own decision's block when that block is here.
  - Columns are the decision's options in the first order (permutations by definition index, identity first) in which every multi-option cell's options are adjacent. With none, the branch is a list of full-width rows under a warning (`conflict`), each row noting its options.
  - Rows are a skyline: each cell goes in the first row above every column it covers, so each column keeps definition order and a nested block sits right under its decision.
  - Each row is its own grid with the same template (`GRID_COLS[n]`), each cell `COL_START`/`COL_SPAN`, so columns align from row to row.
- **Literal classes.** The CSP allows no `style`, and Tailwind emits only classes it finds written out, so `components/branch/layoutClasses.ts` spells every grid, start, span and phase-width class; `MAX_COLUMNS` equals the backend's `DECISION_OPTIONS_MAX` (pinned by `tests/uiContract.test.mjs`).
- **Phase width.** A layout has a width in units (a step 1; a branch its columns × its widest cell per column; a phase its widest block). `phaseWidth(units)` maps it to the column's width class (1 unit is `w-72`); past the largest class the columns shrink and text wraps.
- **Board height.** The board fills the pane below the view's header and scrolls on both axes, so its horizontal scrollbar sits at the pane's bottom edge however tall the phases are. The list views' roots are flex items of `main` too and carry `w-full` (with `mx-auto max-w-4xl`), or auto margins shrink them to fit their content. The chain is `main` (flex column) → view root (`flex-1 min-h-0`) → `BoardLayout` row (`flex-1 min-h-64`) → board (`flex-1 overflow-auto`). Every level sets `min-h-0` or an explicit floor: an automatic min height would pull the board's content height up the chain. The board scrolls as one region with columns at natural height, so `DependencyArrows` coordinates (relative to each column's list) are unaffected by scrolling.

- `body` sets `overflow-wrap: anywhere` and `.grid > *, .flex > *` get `min-width: 0` (`src/index.css`): a long unbroken user string wraps and cannot widen a track. List rows clamp long descriptions and titles (`line-clamp`).
- Long-form textareas are capped (`max-h-64`, in `components/ui/textarea.tsx`).
- Count and id spans next to long titles are `shrink-0 whitespace-nowrap`; the title absorbs the shrink.
- The step panel sits beside the board from `lg` (1024 px) up, hugs its content when short, and when long reaches the pane bottom (`max-h-full`) and scrolls on its own. Below `lg` it stacks under the board, which keeps its `min-h-64` floor; a tall panel makes `main` scroll to it.
- Badge, alert and status-line text is `text-foreground` on a tinted background with a hue border, for 4.5:1 contrast in both themes.

## Rendering user content

User content always renders as text: names, titles, descriptions, DoD, item text, command shell, param labels, patterns and values, proof, artifact paths, labels, content, snapshots, output tails, refusal messages and details, conductor labels, session ids.

- Only React text children; proof and output in `<pre className="whitespace-pre-wrap break-words">`.
- No `<a>`; in-app navigation is a `<button>`. No Markdown.
- Every URL is relative (`api/…`): a root-relative `/api` would reach cc's API.

Enforced by:
- `tests/frontendSafety.test.mjs`: source scan for raw-HTML sinks, `eval`, data-built `href`/`src`, any `<a>`, `style` by any route, `pushState`, `location.hash =`, `window.parent`, a `/api` literal, `fetch(` outside `lib/api.ts`, `new EventSource` outside `lib/sse.ts`, and style-injecting or markdown imports. Each rule proves itself on known-bad samples.
- `frontend/src/security/renderAsText.test.tsx`: hostile payloads in every user string across the lists, the editor and every run panel; asserts no `img`, `script` or `a[href]`, nothing executed, payload present as text.
- The harness fails on any CSP violation, console error, page error, failed request or response of status 400 or above.

## CSP constraints

`CSP` in `server.js` is `style-src 'self'`. So:
- no library that injects `<style>` (`radix-ui`, `sonner`); dialogs and selects are native;
- no `style` prop or attribute; SVG is drawn with attributes;
- the build has no inline script or style (`tests/dist.test.mjs`).

## Theme

- Colours come only from cc theme tokens through the `@theme inline` aliases in `src/index.css` (`--background`, `--foreground`, `--card`, `--popover`, `--primary`, `--secondary`, `--muted`, `--accent` and their `-foreground` pairs, `--destructive`, `--border`, `--input`, `--ring`, `--success`, `--warning`, `--info`, plus `--radius`). cc has no `--destructive-foreground`.
- `src/cc-theme-fallback.css` is an `@layer base` snapshot of cc's `:root` and `.dark` for standalone use. Embedded, cc's `pluginTheme.css` wins.
- No theme toggle: the bridge drives the theme; standalone, `theme-init.js` follows the OS.
- `tests/frontendTheme.test.mjs` bans literal colours, Tailwind palette classes and colour utilities off the token set. With `CC_THEME_TOKENS=<cc's web/src/themeTokens.css>` it also checks every token used exists in cc's file.

## Tests

| Command | Runs |
|---|---|
| `npm test` | `typecheck`, then `test:server`, then `test:ui` |
| `npm run test:ui` | Vitest + happy-dom: `lib/*.test.ts` and component tests |
| `npm run test:server` | `tests/run.mjs` (node:test): the backend plus `frontendSafety`, `frontendTheme`, `uiContract`, `dist` |
| `npm run harness` | builds, then `harness/playwright/guard-check.mjs`, then `harness/playwright/golden-path.mjs` |

- Seams: `test/stubFetch.ts` (route table → `Response`), `test/fakeEventSource.ts`, `test/fakeResizeObserver.ts`; `test/setup.ts` resets the stream, route and history and polyfills `<dialog>` open/close. No test uses a real network or a long sleep.
- `tests/uiContract.test.mjs` imports `frontend/src/lib/*.ts` and `components/branch/layoutClasses.ts` and checks them against `src/validate.js` and `src/limits.js` (step types, deciders, `artifactsRequired` per type, slug pattern, a draft built with every type validates, drafts edited with the decision and condition operations validate, stored form round-trips, the class tables cover `DECISION_OPTIONS_MAX` columns).
- `tests/dist.test.mjs` runs only when `frontend/dist/index.html` exists.

## Harness

`npm run harness` needs two env vars:
- `CC_PROJECTS_ROOT`: the shared code-playwright is resolved from `$CC_PROJECTS_ROOT/.plugins/code-playwright`.
- `CC_SOURCE_DIR`: the absolute path of a code-conductor checkout. Unset, or missing a source file, the harness exits 1 before launching Chromium.

It boots `server.js` against the shared fake cc (`fakeCc()` in `tests/_helpers.mjs`) with `CONDUCTOR_PLUGIN_DATA_DIR` and `PROJECTS_ROOT` in a sandbox, and writes `harness/playwright/screenshots/NN-<name>.png` (git-ignored).

The page loads through the fake cc, as in live cc, at `/plugins/code-protocol/` (`harness/playwright/ccHost.mjs`, installed with `fakeCc().setHost`):
- `GET /pluginBridge.js` serves `web/src/features/views/pluginBridge.js` and `GET /pluginTheme.css` serves `web/src/themeTokens.css` under cc's header comment and `/* cc:tokens */` marker, both from `CC_SOURCE_DIR`. The theme omits cc's Geist `@font-face` block: this page uses system fonts and never requests them.
- Every other request under `/plugins/code-protocol/` is proxied to the plugin with the prefix stripped, SSE included. The plugin-side request closes when the browser closes the response, so page loads do not accumulate event subscribers.
- `guard-check.mjs` runs first and proves the guard fails on what it must (an unexpected 404, a missing cc root file, a failed subresource, an expectation that leaks past its window or never happens, an aborted request other than the event stream) and passes a clean load.

It asserts:
- title and h1; the editor builds a two-phase protocol and saves;
- layout (1440×900 and 900×800 with six phases): columns side by side, cards stacked, every arrow ends within 2 px of its cards' right-edge midpoints, the step panel clear of the board, the page never scrolls horizontally, the board does at 900 px; light and dark;
- board pinning (`assertBoardPinned`): the board's bottom is at the pane bottom for short phases and for a 30-step phase alike (same rect, the tall phase scrolls inside the board, `main` does not), in the editor and the run view with and without a selected step; arrows stay on their cards after the board scrolls; at 1440×300 the board keeps its floor; at 375 and 320 px the panel stacks under the board (at the pane bottom with no step selected) and nothing overflows. Screenshots show scrollbars only if Chromium honours `Emulation.setScrollbarsHidden`; the rect assertions are the proof;
- run parameters: the editor declares a param and a step titled `Fix {{ticket}}` and saves; the start dialog refuses a non-matching value with one expected 400 (`expectFailure`) and an inline field error, then starts with a valid one; the run shows its Parameters block and the substituted title; nothing overflows, light and dark; `assertBoardPinned` still holds in the editor with a parameter row;
- a revision conflict keeps the draft and the other edit;
- a run: Ship locked, proof via MCP updates the open page without reload, run check, human sign-off (the fake cc receives the conductor message), reopen cascade, unassign and reassign;
- no overflow: `main`, every panel, card, list row and heading have `scrollWidth ≤ clientWidth`, with 200-char unbroken names and titles, a 3000-char description, a 190-line definition of done, a long proof token and artifact label, and a 30-edge fan-in whose arrows stay inside the gutter;
- narrow widths (500, 400 and 360 px): the panel stacks under the board, nothing overflows, and a phase chip's `done/total` count stays on one line beside a 120-char phase title;
- contrast of badge, alert and status text is at least 4.5:1, and of locked-card borders at least 3:1, light and dark;
- branches (`assertBranchLayout`, at 1440, 900 and 360 px): an editor-built decision with a step per option, one spanning both and a rejoin step, with cross-column dependencies (`both` and `rejoin` on `alpha`); the per-option cards share a row side by side, no arrow passes through a card or a `[data-arrow-obstacle]` element, nor into its own two cards except within 4 px of each one's right-edge midpoint where it starts and ends (`assertArrowsClear`, after waiting until every path's ends sit on their cards' current midpoints, sampling every path each 1 px; also on a decision whose second option is empty, with a 200-character option label whose "Add step to" button stays one line), the spanning card's cell is within 2 px of the first column's left and the second's right, the rejoin card is full width like the decision, nothing overflows and the page never scrolls horizontally; a later phase's step on one option shows under "Branches of <decision>";
- a human-decided run: every column pending, nothing overflows at 320 px with the decision form open, then a choice in the page greys the other branch ("not applicable: …") and the phase on the other option, the conductor gets "A human decided", the phase completes with the skipped step, and skipped cards keep 4.5:1 text and 3:1 border contrast, light and dark; a done decision offers no reopen;
- a worker-decided run: `submit_proof {option}` over MCP and the conductor's accept give the reverse, and a reopen of the decision answers 409 `DECISION_FINAL`;
- after every page, no response of status 400 or above, failed request, console error, page error or CSP violation. The tolerances are the `api/events` stream aborted by a navigation, the step-4 409 for that one `PUT`, the `DECISION_FINAL` 409 of the worker-decided run, and the 400 of the refused param value (`expectFailure`, which fails if the 409 does not happen exactly once).
