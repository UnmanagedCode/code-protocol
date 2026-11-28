// Visual-verification golden path (npm run harness, which builds first).
// Boots the plugin against the shared fake cc (tests/_helpers.mjs `fakeCc`) with a sandboxed data dir and
// PROJECTS_ROOT, then drives the editor and the run tracker in real Chromium: defines a protocol, checks
// the column/arrow layout geometry (two viewports, light and dark), hits a revision conflict, starts a run,
// lets the conductor and a worker prove steps over MCP (the page updates live, no reload), runs a check,
// signs off as a human, reopens with a cascade and reassigns the conductor, then builds a branching protocol
// (a decision, steps per option, a step spanning both) and runs it decided by a human in the page and by a worker
// over MCP, writing screenshots/NN-<name>.png.
// The page loads through the fake cc at /plugins/code-protocol/ (harness/playwright/ccHost.mjs), which serves cc's
// pluginBridge.js and pluginTheme.css from the checkout in CC_SOURCE_DIR and proxies the rest to the plugin.
// Fails (exit 1) on any failed assertion, or any response >= 400, failed request, console or page error or CSP
// violation (see `guard`); the only tolerances are the step-4 409, the DECISION_FINAL 409 of step 14 and the stream
// aborted by navigation.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadHarness } from './codePlaywright.mjs';
import { bootProtocol } from './boot.mjs';
import { ccHost, ccRootFiles, PLUGIN_PATH } from './ccHost.mjs';
import { assertContrast, board, card, details, guard, phase, phaseAt, runPhase, stepForm, until } from './ui.mjs';
import { fakeCc, cleanup } from '../../tests/_helpers.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHOTS = path.join(HERE, 'screenshots');
const DESKTOP = { width: 1440, height: 900 };
const NARROW = { width: 900, height: 800 };
const CONDUCTOR = { sessionId: 'c0nd0001', project: '.conduct' };
const WORKER = { sessionId: 'w0rker0a', project: 'demo' };

const files = ccRootFiles();
const { withPage } = await loadHarness();
await fs.rm(SHOTS, { recursive: true, force: true });
await fs.mkdir(SHOTS, { recursive: true });
// Colours transition when the theme flips: let every animation finish before the picture.
const shot = async (page, name) => {
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))));
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
};

const fake = await fakeCc();
fake.setInstances([{ sessionId: 'c0nd0001', project: '.conduct', status: 'idle', displayLabel: 'Conductor' }]);
const srv = await bootProtocol({ conductorUrl: fake.env.CONDUCTOR_URL });
fake.setHost(ccHost({ pluginUrl: srv.url, files }));
const PAGE = `${fake.env.CONDUCTOR_URL}${PLUGIN_PATH}`;

// ---- node-side API access (what a conductor, a worker or another editor would do) ----
const http = async (method, p, body) => {
  const res = await fetch(srv.url + p, { method, headers: body === undefined ? undefined : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : undefined };
};
async function mcp(tool, args, caller) {
  const r = await http('POST', '/api/mcp', { tool, arguments: args, caller, format: 'json' });
  assert.equal(r.status, 200, `${tool} HTTP`);
  assert.equal(r.json.code, undefined, `${tool} refused: ${r.json.code} ${r.json.error}`);
  return r.json.structured;
}

// ---- layout geometry ----
async function assertLayout(page, label) {
  const phases = await page.locator('section[data-phase-id]').evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }));
  assert.ok(phases.length >= 2, `${label}: phases`);
  for (let i = 0; i < phases.length; i++) {
    assert.ok(Math.abs(phases[i].y - phases[0].y) < 1, `${label}: phase ${i} top ${phases[i].y} vs ${phases[0].y}`);
    if (i > 0) assert.ok(phases[i].x >= phases[i - 1].x + phases[i - 1].w - 0.5, `${label}: phase ${i} overlaps phase ${i - 1}`);
  }
  const stacks = await page.locator('section[data-phase-id]').evaluateAll((els) => els.map((s) => [...s.querySelectorAll('[data-step-id]')].map((c) => { const r = c.getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; })));
  stacks.forEach((cards, p) => cards.forEach((c, i) => { if (i > 0) assert.ok(c.top >= cards[i - 1].bottom - 0.5, `${label}: phase ${p} card ${i} overlaps the one above`); }));
  const dims = await page.evaluate(() => ({ docW: document.documentElement.scrollWidth, innerW: innerWidth }));
  assert.ok(dims.docW <= dims.innerW, `${label}: the page scrolls horizontally (${dims.docW} > ${dims.innerW}); only the board may`);
  await assertNoOverflow(page, label);
  await assertArrowsInGutter(page, label);
}

// Nothing may widen the page: not main, not a panel, not a card, row or heading (long unbroken user text).
async function assertNoOverflow(page, label) {
  const o = await page.evaluate(() => {
    const over = (el) => el.scrollWidth > el.clientWidth + 1;
    const m = document.querySelector('main');
    return {
      doc: [document.documentElement.scrollWidth, innerWidth],
      main: [m.scrollWidth, m.clientWidth],
      wide: [...document.querySelectorAll('aside, [data-step-id], [data-run-id], [data-protocol-id], h2, h3, section[data-phase-id], [data-phase-status]')].filter(over).map((e) => `${e.tagName}${e.dataset.stepId ? `[${e.dataset.stepId}]` : ''} ${e.scrollWidth}>${e.clientWidth}`).slice(0, 5),
    };
  });
  assert.ok(o.doc[0] <= o.doc[1], `${label}: the page scrolls horizontally (${o.doc})`);
  assert.ok(o.main[0] <= o.main[1] + 1, `${label}: main scrolls horizontally (${o.main}): something is wider than the page`);
  assert.deepEqual(o.wide, [], `${label}: content overflows its box`);
}

// After a layout change the arrows recompute on a ResizeObserver: wait until every path starts and ends on its cards'
// current right-edge midpoints (within 1 px).
async function arrowsSettled(page, label) {
  await until(() => page.evaluate(() => [...document.querySelectorAll('path[data-from][data-to]')].every((p) => {
    const m = p.getScreenCTM();
    const at = (len) => new DOMPoint(p.getPointAtLength(len).x, p.getPointAtLength(len).y).matrixTransform(m);
    const section = p.closest('section');
    const tip = (id) => { const r = section.querySelector(`[data-step-id="${id}"]`).getBoundingClientRect(); return [r.right, (r.top + r.bottom) / 2]; };
    const near = (q, [x, y]) => Math.hypot(q.x - x, q.y - y) <= 1;
    return near(at(0), tip(p.dataset.from)) && near(at(p.getTotalLength()), tip(p.dataset.to));
  })), `${label}: arrows recomputed`);
}

// Wide viewports put the step panel beside the board, narrow ones (below lg) stack it under the board.
async function assertPanelPlacement(page, label) {
  const [b, d, w] = [await board(page).boundingBox(), await details(page).boundingBox(), page.viewportSize().width];
  if (w >= 1024) assert.ok(b.x + b.width <= d.x + 0.5, `${label}: the board overlaps the step panel`);
  else assert.ok(d.y >= b.y + b.height - 0.5 && d.x >= 0 && d.x + d.width <= w + 0.5, `${label}: the panel should sit under the board, inside the viewport`);
}

// The phase board fills the pane below the header, so its scrollbar sits at the pane's bottom edge whatever the
// phases' height. Scrolls <main> to its end, then measures rects (scroll-invariant, and scrollbars are painted inside
// the board's border box). `anchor` is what must end at the pane bottom: the board (side by side) or the panel (stacked).
// `pinned: false` skips that check (a tall panel pushes the board up; only its floor applies).
async function boardMetrics(page) {
  return page.evaluate(() => {
    const main = document.querySelector('main');
    main.scrollTop = main.scrollHeight;
    const b = document.querySelector('[role=group][aria-label=Phases]');
    const a = document.querySelector('aside[aria-label="Step details"]');
    const m = main.getBoundingClientRect(), br = b.getBoundingClientRect(), ar = a.getBoundingClientRect();
    return {
      pad: parseFloat(getComputedStyle(main).paddingBottom),
      mainBottom: m.bottom, boardTop: br.top, boardBottom: br.bottom, boardHeight: br.height, boardWidth: br.width, boardLeft: br.left,
      asideTop: ar.top, asideBottom: ar.bottom,
      sw: b.scrollWidth, cw: b.clientWidth, sh: b.scrollHeight, ch: b.clientHeight,
      mainSh: main.scrollHeight, mainCh: main.clientHeight, pageSw: document.documentElement.scrollWidth, pageCw: document.documentElement.clientWidth,
    };
  });
}
async function assertBoardPinned(page, label, { panelBelow = false, pinned = true } = {}) {
  const m = await boardMetrics(page);
  const anchor = panelBelow ? m.asideBottom : m.boardBottom;
  if (pinned) assert.ok(m.mainBottom - anchor >= -0.5 && m.mainBottom - anchor <= m.pad + 1, `${label}: the ${panelBelow ? 'panel' : 'board'} should end at the pane bottom (gap ${m.mainBottom - anchor}, padding ${m.pad})`);
  if (panelBelow) assert.ok(Math.abs(m.asideTop - m.boardBottom - 16) <= 1, `${label}: the panel sits one gap under the board (${m.asideTop - m.boardBottom})`);
  assert.ok(m.sw > m.cw, `${label}: the board scrolls horizontally (${m.sw} > ${m.cw})`);
  assert.ok(m.boardHeight >= 255, `${label}: the board keeps its 16rem floor (${m.boardHeight})`);
  assert.ok(m.pageSw <= m.pageCw, `${label}: the page never scrolls horizontally`);
  return m;
}

// The list views are flex items of <main> (a flex column): without `w-full`, their auto margins shrink them to
// fit-content (called on the empty lists, whose fit-content width is far below the cap; long names would hide it). Pins: the list root is <main>'s content width capped at max-w-4xl (896 px), horizontally centred.
async function assertListRoot(page, label) {
  const m = await page.evaluate(() => {
    const main = document.querySelector('main');
    const root = main.firstElementChild.getBoundingClientRect();
    // The content box: clientLeft/clientWidth exclude the border and the vertical scrollbar.
    const mr = main.getBoundingClientRect(), cs = getComputedStyle(main);
    const left = mr.left + main.clientLeft + parseFloat(cs.paddingLeft), right = mr.left + main.clientLeft + main.clientWidth - parseFloat(cs.paddingRight);
    return { w: root.width, expected: Math.min(right - left, 896), leftGap: root.left - left, rightGap: right - root.right };
  });
  assert.ok(Math.abs(m.w - m.expected) <= 1, `${label}: the list root is ${m.w} px wide, expected ${m.expected}`);
  assert.ok(Math.abs(m.leftGap - m.rightGap) <= 1, `${label}: the list root is centred (${m.leftGap} vs ${m.rightGap})`);
}

// Arrow curves stay inside their column's gutter, however many overlap.
async function assertArrowsInGutter(page, label) {
  const bad = await page.evaluate(() => [...document.querySelectorAll('path[data-from][data-to]')].filter((p) => {
    const list = p.ownerSVGElement.parentElement.getBoundingClientRect();
    return p.getBoundingClientRect().right > list.right + 0.5;
  }).map((p) => `${p.dataset.from}>${p.dataset.to}`));
  assert.deepEqual(bad, [], `${label}: arrows escape the gutter`);
}

async function assertArrows(page, label, expected = 2) {
  const arrows = await page.evaluate(() => [...document.querySelectorAll('path[data-from][data-to]')].map((p) => {
    const section = p.closest('section');
    const m = p.getScreenCTM();
    const at = (len) => { const q = p.getPointAtLength(len); const r = new DOMPoint(q.x, q.y).matrixTransform(m); return [r.x, r.y]; };
    const mid = (id) => { const b = section.querySelector(`[data-step-id="${id}"]`).getBoundingClientRect(); return [b.right, (b.top + b.bottom) / 2]; };
    return { from: p.dataset.from, to: p.dataset.to, start: at(0), end: at(p.getTotalLength()), a: mid(p.dataset.from), b: mid(p.dataset.to) };
  }));
  assert.equal(arrows.length, expected, `${label}: one arrow per dependency edge`);
  for (const a of arrows) {
    const near = (p, q, what) => assert.ok(Math.hypot(p[0] - q[0], p[1] - q[1]) <= 2, `${label}: arrow ${a.from}>${a.to} ${what} ${p} is not at ${q}`);
    near(a.start, a.a, 'starts at the dependency card');
    near(a.end, a.b, 'ends at the dependent card');
  }
}

// Branch columns: the per-option cards sit side by side, a two-option card spans exactly both columns, the step
// after the branch runs full width, and nothing widens the page (only the board scrolls).
async function assertBranchLayout(page, label) {
  const box = (sel) => page.locator(sel).first().evaluate((e) => { const r = e.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top }; });
  const [alpha, beta] = [await box('[data-step-id="alpha"]'), await box('[data-step-id="beta"]')];
  assert.ok(Math.abs(alpha.t - beta.t) <= 2, `${label}: Alpha and Beta share a row (${alpha.t} vs ${beta.t})`);
  assert.ok(alpha.r <= beta.l, `${label}: Alpha sits left of Beta (${alpha.r} > ${beta.l})`);
  const both = await page.locator('[data-step-id="both"]').evaluate((e) => { const r = e.closest('[data-cell]').getBoundingClientRect(); return { l: r.left, r: r.right }; });
  const [colA, colB] = [await box('[data-branch="choose"] [data-option-id="option-a"]'), await box('[data-branch="choose"] [data-option-id="option-b"]')];
  assert.ok(Math.abs(both.l - colA.l) <= 2 && Math.abs(both.r - colB.r) <= 2, `${label}: the spanning card covers both columns (${JSON.stringify({ both, colA, colB })})`);
  const [choose, rejoin] = [await box('[data-step-id="choose"]'), await box('[data-step-id="rejoin"]')];
  assert.ok(Math.abs(choose.l - rejoin.l) <= 2 && Math.abs(choose.r - rejoin.r) <= 2, `${label}: the rejoin card is full width like the decision (${JSON.stringify({ choose, rejoin })})`);
  await assertNoOverflow(page, label);
  await assertArrowsClear(page, label);
}

// No dependency arrow passes through a card, a column header or an editor control (`[data-arrow-obstacle]`) of its
// phase; inside its own two cards only the arrowhead end may lie (within 4 px of that card's right-edge midpoint).
// Every path is sampled each 1 px of its length (1 px inset on every box).
async function assertArrowsClear(page, label) {
  await arrowsSettled(page, label);
  const crossings = await page.evaluate(() => [...document.querySelectorAll('path[data-from][data-to]')].flatMap((p) => {
    const m = p.getScreenCTM();
    const len = p.getTotalLength();
    const points = Array.from({ length: Math.ceil(len) + 1 }, (_, i) => new DOMPoint(p.getPointAtLength(Math.min(i, len)).x, p.getPointAtLength(Math.min(i, len)).y).matrixTransform(m));
    const boxes = [...p.closest('section').querySelectorAll('[data-step-id], [data-arrow-obstacle]')];
    return boxes.flatMap((c) => {
      const r = c.getBoundingClientRect();
      const own = c.dataset.stepId !== undefined && (c.dataset.stepId === p.dataset.from || c.dataset.stepId === p.dataset.to);
      const tip = [r.right, (r.top + r.bottom) / 2];
      const n = points.filter((q) => q.x > r.left + 1 && q.x < r.right - 1 && q.y > r.top + 1 && q.y < r.bottom - 1 && !(own && Math.hypot(q.x - tip[0], q.y - tip[1]) <= 4)).length;
      const what = c.dataset.stepId ?? (c.dataset.optionId ? `header ${c.dataset.optionId}` : c.textContent.trim().slice(0, 30) || c.tagName);
      return n > 0 ? [`${p.dataset.from}>${p.dataset.to} crosses ${what} (${n} of ${points.length} points)`] : [];
    });
  }));
  assert.deepEqual(crossings, [], `${label}: arrows cross cards or controls`);
}

// ---- editor helpers ----
async function editStep(page, locator, spec) {
  await locator.click();
  const form = stepForm(page);
  if (spec.title !== undefined) await form.getByLabel('Title', { exact: true }).fill(spec.title);
  if (spec.type) await form.getByLabel('Type', { exact: true }).selectOption(spec.type);
  if (spec.shell) await form.getByLabel('Shell command').fill(spec.shell);
  if (spec.items) {
    for (let i = 0; i < spec.items.length; i++) {
      if (i > 0) await form.getByRole('button', { name: 'Add item' }).click();
      await form.getByLabel(`Item ${i + 1} text`).fill(spec.items[i]);
    }
  }
  for (const d of spec.dependsOn ?? []) await form.getByRole('checkbox', { name: new RegExp(`${d}$`) }).check();
  if (spec.question) await form.getByLabel('Question').fill(spec.question);
  if (spec.id) await form.getByLabel('Step id').fill(spec.id);
}

async function main() {
  await withPage(async (page, { context }) => {
    // withPage's relay also prints the 409 step 4 provokes on purpose. Swap it for one that prints console
    // warnings only (`guard` records errors, not warnings), so a page warning still shows up in the output.
    context.removeAllListeners('console');
    context.on('console', (m) => { if (m.type() === 'warning') console.log(`[page warning] ${m.text()}`); });
    const g = await guard(page);

    // 1. Empty list; the page got cc's two root files
    const rootFiles = {};
    page.on('response', (r) => { rootFiles[new URL(r.url()).pathname] = { status: r.status(), type: r.headers()['content-type'] ?? '' }; });
    await page.goto(`${PAGE}/`);
    await page.getByText('No protocols yet.').waitFor();
    await assertListRoot(page, 'empty protocol list');
    assert.equal(await page.title(), 'Code Protocol');
    assert.equal(await page.locator('h1').count(), 1);
    assert.equal(await page.locator('h1').innerText(), 'Code Protocol');
    assert.equal(rootFiles['/pluginBridge.js']?.status, 200, 'cc serves /pluginBridge.js');
    assert.match(rootFiles['/pluginBridge.js'].type, /javascript/);
    assert.equal(rootFiles['/pluginTheme.css']?.status, 200, 'cc serves /pluginTheme.css');
    assert.match(rootFiles['/pluginTheme.css'].type, /text\/css/);
    await shot(page, '01-empty-protocol-list');
    await g.assertClean('empty list');

    // 2. The editor: "Release", two phases
    await page.getByRole('button', { name: 'New protocol' }).click();
    await page.getByLabel('Name', { exact: true }).fill('Release');
    await page.getByLabel('Description', { exact: true }).fill('Design, build, test, then ship.');
    let build = phaseAt(page, 0);
    await build.getByLabel('Phase title').fill('Build');
    await build.getByLabel('Phase id').fill('build');
    build = phaseAt(page, 0);
    await editStep(page, build.locator('[data-step-id]').nth(0), { title: 'Design', id: 'design' });
    await build.getByRole('button', { name: 'Add step' }).click();
    await editStep(page, build.locator('[data-step-id]').nth(1), { title: 'Implement', id: 'implement', dependsOn: ['design'] });
    await build.getByRole('button', { name: 'Add step' }).click();
    await editStep(page, build.locator('[data-step-id]').nth(2), { title: 'Tests', id: 'tests', type: 'command', shell: 'true', dependsOn: ['implement'] });
    await page.getByRole('button', { name: 'Add phase' }).click();
    const ship = phaseAt(page, 1);
    await ship.getByLabel('Phase title').fill('Ship');
    await ship.getByLabel('Phase id').fill('ship');
    await editStep(page, ship.locator('[data-step-id]').nth(0), { title: 'Approve', id: 'approve', type: 'human' });
    await ship.getByRole('button', { name: 'Add step' }).click();
    await editStep(page, ship.locator('[data-step-id]').nth(1), { title: 'Checklist', id: 'checklist', type: 'checklist', items: ['Docs updated', 'Changelog written'] });
    await page.getByRole('button', { name: 'Save' }).click();
    await page.getByText('rev 1').waitFor();
    const protocolId = new URL(page.url()).searchParams.get('id');
    assert.match(protocolId, /^p-[0-9a-f]{10}$/);
    await card(page, 'tests').click();
    await page.locator('path[data-from]').first().waitFor({ state: 'attached' });
    await shot(page, '02-editor');
    await g.assertClean('editor');

    // 3. Layout: columns side by side, cards stacked, arrows end on the cards, the panel clear of the board
    await assertLayout(page, '1440');
    await assertArrows(page, '1440');
    await assertPanelPlacement(page, '1440');
    await page.emulateMedia({ colorScheme: 'light' });
    await page.waitForFunction(() => !document.documentElement.classList.contains('dark'));
    await shot(page, '03-editor-light');
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForFunction(() => document.documentElement.classList.contains('dark'));
    await shot(page, '03-editor-dark');
    await page.emulateMedia({ colorScheme: 'light' });
    await page.waitForFunction(() => !document.documentElement.classList.contains('dark'));
    await page.setViewportSize(NARROW);
    for (let i = 0; i < 4; i++) await page.getByRole('button', { name: 'Add phase' }).click();
    assert.equal(await page.locator('section[data-phase-id]').count(), 6);
    await assertLayout(page, '900 × 6 phases');
    await assertPanelPlacement(page, '900 × 6 phases');
    const scrolls = await board(page).evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth }));
    assert.ok(scrolls.sw > scrolls.cw, `the board itself scrolls at 900 px (${scrolls.sw} > ${scrolls.cw})`);
    await shot(page, '03-editor-narrow-six-phases');
    await g.assertClean('narrow editor');
    await page.setViewportSize(DESKTOP);
    await page.goto(`${PAGE}/?view=protocol&id=${protocolId}`);
    await page.getByText('rev 1').waitFor();

    // 4. A revision conflict: edit in the UI, then someone else saves, then Save
    await page.getByLabel('Description', { exact: true }).fill('Edited in the UI');
    const stored = (await http('GET', `/api/protocols/${protocolId}`)).json.protocol;
    const theirs = await http('PUT', `/api/protocols/${protocolId}`, { revision: stored.revision, name: 'Release (renamed elsewhere)', description: stored.description, phases: stored.phases });
    assert.equal(theirs.status, 200);
    await page.getByText(/changed elsewhere \(now revision 2\)/).waitFor();
    const conflictDone = g.expectFailure({ method: 'PUT', path: `${PLUGIN_PATH}/api/protocols/${protocolId}`, status: 409 }); // the refusal this step provokes
    await page.getByRole('button', { name: 'Save' }).click();
    const conflict = page.getByText(/Saved by someone else/);
    await conflict.waitFor();
    conflictDone();
    assert.match(await conflict.innerText(), /revision 2/);
    const after = (await http('GET', `/api/protocols/${protocolId}`)).json.protocol;
    assert.equal(after.name, 'Release (renamed elsewhere)');
    assert.equal(after.description, stored.description, 'nothing was saved over the other edit');
    assert.equal(await page.getByLabel('Description', { exact: true }).inputValue(), 'Edited in the UI', 'the draft is kept');
    await shot(page, '04-revision-conflict');
    await assertContrast(page, 'conflict alerts (light)');
    await page.getByRole('button', { name: 'Reload' }).click();
    await page.getByRole('button', { name: 'Discard and reload' }).click();
    await page.getByText('rev 2').waitFor();
    assert.equal(await page.getByLabel('Name', { exact: true }).inputValue(), 'Release (renamed elsewhere)');
    await g.assertClean('conflict');

    // 5. Start a run, choosing the fake conductor
    await page.getByRole('button', { name: 'Runs', exact: true }).click();
    await page.getByText('No runs.').waitFor();
    await assertListRoot(page, 'empty run list');
    await page.getByRole('button', { name: 'Start run' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Protocol').selectOption(protocolId);
    await dialog.getByLabel('Title (optional)').fill('Release 1');
    await dialog.getByLabel('Project (optional)').fill('demo');
    await dialog.getByLabel('Conductor').selectOption('c0nd0001');
    await dialog.getByRole('button', { name: 'Start run' }).click();
    await page.getByRole('heading', { name: 'Release 1' }).waitFor();
    const runId = new URL(page.url()).searchParams.get('id');
    assert.match(runId, /^r-[0-9a-f]{10}$/);
    assert.equal(await runPhase(page, 'ship').getAttribute('data-phase-status'), 'locked');
    for (const id of ['approve', 'checklist']) assert.equal(await card(page, id).getAttribute('data-locked'), 'true', `${id} is marked locked`);
    assert.equal(await runPhase(page, 'build').getAttribute('data-phase-status'), 'active');
    await shot(page, '05-run-started');
    await g.assertClean('run started');

    // 6. Proof over MCP; the open page updates without a reload
    await page.evaluate(() => { window.__marker = 'still here'; });
    await mcp('submit_proof', { runId, stepId: 'design', proof: 'Design reviewed and agreed.', accept: true }, CONDUCTOR);
    await until(async () => (await card(page, 'design').getAttribute('data-status')) === 'done', 'design done via SSE');
    await mcp('submit_proof', { runId, stepId: 'implement', proof: 'Implemented in src/app.ts; all unit tests pass.' }, WORKER);
    await card(page, 'implement').click();
    await until(async () => (await card(page, 'implement').getAttribute('data-status')) === 'proof-submitted', 'implement proof-submitted via SSE');
    await details(page).getByRole('region', { name: 'Pending submission' }).getByText('Implemented in src/app.ts; all unit tests pass.').waitFor();
    await shot(page, '06-pending-proof');
    await mcp('review_proof', { runId, stepId: 'implement', verdict: 'accept' }, CONDUCTOR);
    await until(async () => (await card(page, 'implement').getAttribute('data-status')) === 'done', 'implement done via SSE');
    assert.equal(await page.evaluate(() => window.__marker), 'still here', 'the page was not reloaded');
    await g.assertClean('proof via MCP');

    // 7. Run check
    await card(page, 'tests').click();
    await details(page).getByRole('button', { name: 'Run check' }).click();
    const result = details(page).getByRole('region', { name: 'Check result' });
    await result.getByText('passed').waitFor();
    await result.getByText('exit 0').waitFor();
    await until(async () => (await runPhase(page, 'build').getAttribute('data-phase-status')) === 'complete', 'Build complete');
    assert.equal(await runPhase(page, 'ship').getAttribute('data-phase-status'), 'active');
    await shot(page, '07-check-passed');
    await assertContrast(page, 'run with complete/passed/active (light)');
    await g.assertClean('check');

    // 8. Human sign-off with a content artifact
    await card(page, 'approve').click();
    const panel = details(page);
    await panel.getByLabel('Proof').fill('Reviewed the release notes; good to ship.');
    await panel.getByRole('button', { name: /Content artifact/ }).click();
    await panel.getByLabel('Artifact 1 label').fill('Release notes');
    await panel.getByLabel('Artifact 1 content').fill('v1.0: the first release.');
    await panel.getByRole('button', { name: 'Sign off' }).click();
    await until(async () => (await card(page, 'approve').getAttribute('data-status')) === 'done', 'approve done');
    await panel.getByRole('region', { name: 'Sign-off' }).getByText('Reviewed the release notes; good to ship.').waitFor();
    const prompted = await until(() => fake.prompts().find((r) => r.body?.sessionId === 'c0nd0001' && /A human signed off/.test(r.body.text)), 'the sign-off message to the conductor', 8000);
    assert.match(prompted.body.text, /\[code-protocol\] A human signed off/);
    await shot(page, '08-signed-off');
    await g.assertClean('sign-off');

    // 9. Reopen design: the cascade reopens its dependents and re-locks Ship
    await card(page, 'design').click();
    await panel.getByRole('button', { name: 'Reopen step' }).click();
    await panel.getByLabel('Reason').fill('The design missed a case.');
    await panel.getByRole('button', { name: 'Confirm reopen' }).click();
    await until(async () => (await card(page, 'design').getAttribute('data-status')) !== 'done', 'design reopened');
    for (const id of ['implement', 'tests']) await until(async () => (await card(page, id).getAttribute('data-status')) !== 'done', `${id} reopened by the cascade`);
    await until(async () => (await runPhase(page, 'ship').getAttribute('data-phase-status')) === 'locked', 'Ship locked again');
    const cleared = panel.getByRole('region', { name: 'Last cleared' });
    await cleared.waitFor();
    assert.match(await cleared.innerText(), /reopened/);
    await panel.getByRole('region', { name: 'Trail' }).getByText('reopened', { exact: true }).first().waitFor();
    await shot(page, '09-reopened');
    await assertContrast(page, 'run with in-progress/done/locked (light)');
    await assertContrast(page, 'locked card borders (light)', { selector: '[data-locked=true]', prop: 'borderTopColor', min: 3 });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForFunction(() => document.documentElement.classList.contains('dark'));
    await shot(page, '09-reopened-dark');
    await assertContrast(page, 'run with in-progress/done/locked (dark)');
    await assertContrast(page, 'locked card borders (dark)', { selector: '[data-locked=true]', prop: 'borderTopColor', min: 3 });
    await page.emulateMedia({ colorScheme: 'light' });
    await page.waitForFunction(() => !document.documentElement.classList.contains('dark'));
    await g.assertClean('reopen');

    // 10. Reassign: unassign, then assign the conductor again
    const conductorOf = async () => (await http('GET', `/api/runs/${runId}`)).json.run.conductorSessionId;
    assert.equal(await conductorOf(), 'c0nd0001');
    await page.getByRole('button', { name: 'Unassign' }).click();
    await until(async () => (await conductorOf()) === null, 'unassigned');
    await page.getByText('unassigned', { exact: true }).waitFor();
    await shot(page, '10-unassigned');
    await page.getByLabel('Assign conductor').selectOption('c0nd0001');
    await until(async () => (await conductorOf()) === 'c0nd0001', 'reassigned');
    await shot(page, '10-reassigned');
    await g.assertClean('reassign');

    // 11. Long unbroken user text and a heavy fan-in must not widen anything or escape the gutter
    const LONG = (c, n) => c.repeat(n);
    const free = (id, title) => ({ id, title, dod: '', type: 'freeform', dependsOn: [] });
    const fan = Array.from({ length: 30 }, (_, i) => free(`f${i}`, `Fan ${i}`));
    const stress = await http('POST', '/api/protocols', {
      name: LONG('N', 200),
      description: LONG('D', 3000),
      phases: [
        { id: 'fan', title: LONG('P', 120), steps: [
          { ...free('wide', LONG('W', 200)), dod: Array.from({ length: 190 }, (_, i) => `line ${i} of a very long definition of done`).join('\n') },
          ...fan,
          { ...free('hub', 'Hub'), dependsOn: fan.map((f) => f.id) },
        ] },
        { id: 'after', title: 'After', steps: [{ id: 'sign', title: 'Sign', dod: '', type: 'human', dependsOn: [] }] },
      ],
    });
    assert.equal(stress.status, 201, JSON.stringify(stress.json));
    const stressId = stress.json.protocol.id;

    await page.goto(`${PAGE}/?view=protocols`);
    await page.locator('[data-protocol-id]').first().waitFor();
    await assertListRoot(page, 'protocol list');
    await page.locator(`[data-protocol-id="${stressId}"]`).waitFor();
    await assertNoOverflow(page, 'protocol list with a 3000-char description');
    const newBtn = await page.getByRole('button', { name: 'New protocol' }).boundingBox();
    assert.ok(newBtn.x + newBtn.width <= DESKTOP.width, 'the New protocol button stays on screen');
    await shot(page, '12-long-protocol-list');

    await page.goto(`${PAGE}/?view=protocol&id=${stressId}`);
    await page.getByLabel('Name', { exact: true }).waitFor();
    await page.locator('path[data-from]').first().waitFor({ state: 'attached' });
    await card(page, 'wide').click();
    await assertNoOverflow(page, 'editor with long names and a 31-step column');
    await assertArrows(page, 'fan-in', 30);
    await assertArrowsInGutter(page, 'fan-in');
    const dod = await stepForm(page).getByLabel('Definition of done').boundingBox();
    assert.ok(dod.height <= 280, `a 190-line definition of done is capped (${dod.height}px)`);
    await shot(page, '13-long-editor');
    await card(page, 'hub').scrollIntoViewIfNeeded();
    await shot(page, '13-fan-in');
    await g.assertClean('long editor');

    const longRun = (await http('POST', '/api/runs', { protocolId: stressId, title: LONG('R', 200), project: 'demo', conductorSessionId: 'c0nd0001' })).json.run;
    await mcp('submit_proof', { runId: longRun.id, stepId: 'f0', proof: `${LONG('A', 300)} ${LONG('b', 60)}`, artifacts: [{ content: LONG('C', 500), label: LONG('L', 150) }] }, CONDUCTOR);
    await page.goto(`${PAGE}/?view=run&id=${longRun.id}&step=f0`);
    await page.getByRole('region', { name: 'Trail' }).waitFor();
    await assertNoOverflow(page, 'run with a 200-char title and a long proof token');
    await shot(page, '14-long-run');
    await g.assertClean('long run');

    await page.getByRole('button', { name: '← Runs' }).click();
    await page.locator(`[data-run-id="${longRun.id}"]`).waitFor();
    await assertNoOverflow(page, 'run list with a 200-char title');
    await shot(page, '15-long-run-list');

    // 12. Narrow viewports: the panel stacks under the board and nothing overflows
    for (const width of [500, 400, 360]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`${PAGE}/?view=run&id=${runId}&step=design`);
      await page.getByRole('region', { name: 'Trail' }).waitFor();
      await assertNoOverflow(page, `run at ${width}`);
      await assertPanelPlacement(page, `run at ${width}`);
      await shot(page, `16-narrow-run-${width}`);
      await page.goto(`${PAGE}/?view=protocol&id=${protocolId}`);
      await card(page, 'design').click();
      await assertNoOverflow(page, `editor at ${width}`);
      await assertPanelPlacement(page, `editor at ${width}`);
      await shot(page, `16-narrow-editor-${width}`);
    }
    // The phase chips' "done/total" counts must not collapse or break, even beside a 120-char phase title.
    await page.goto(`${PAGE}/?view=run&id=${longRun.id}`);
    await page.getByRole('list', { name: 'Phase progress' }).waitFor();
    const counts = await page.locator('[data-progress-count]').evaluateAll((els) => els.map((e) => {
      const r = e.getBoundingClientRect();
      return { text: e.textContent, w: r.width, h: r.height, line: parseFloat(getComputedStyle(e).lineHeight) || 16 };
    }));
    assert.ok(counts.length >= 2, 'the phase chips render');
    for (const c of counts) assert.ok(c.h <= c.line * 1.5 && c.w >= 18, `the count "${c.text}" stays on one line at 360 px (${JSON.stringify(c)})`);
    await assertNoOverflow(page, 'long phase chips at 360');
    await shot(page, '16-narrow-phase-chips-360');
    await page.setViewportSize(DESKTOP);
    await g.assertClean('narrow');

    // The run list shows the run with its progress.
    await page.goto(`${PAGE}/?view=runs&status=active`);
    await page.locator(`[data-run-id="${runId}"]`).waitFor();
    await assertListRoot(page, 'run list');
    await shot(page, '17-run-list');
    await g.assertClean('run list');

    // 13. Branches in the editor: a decision, a step per option, a step on both, a rejoin; a later phase on one option
    await page.goto(`${PAGE}/?view=protocol&id=new`);
    await page.getByLabel('Name', { exact: true }).fill('Branching release');
    const decide = phaseAt(page, 0);
    await decide.getByLabel('Phase title').fill('Decide');
    await decide.getByLabel('Phase id').fill('decide');
    await editStep(page, decide.locator('[data-step-id]').nth(0), { title: 'Choose', id: 'choose', type: 'decision', question: 'Ship through which channel?' });
    const branch = () => phaseAt(page, 0).getByRole('group', { name: 'Branch: Choose' });
    for (const [option, title, id, dependsOn] of [['Option A', 'Alpha work', 'alpha', []], ['Option B', 'Beta work', 'beta', ['alpha']], ['Option A', 'Both channels', 'both', []]]) {
      await branch().getByRole('button', { name: `Add step to ${option}`, exact: true }).click();
      await editStep(page, branch().locator('[data-step-id]').last(), { title, id, dependsOn });
    }
    await stepForm(page).getByRole('checkbox', { name: /Option B/ }).check();
    await stepForm(page).getByRole('checkbox', { name: /alpha$/ }).check();
    await phaseAt(page, 0).getByRole('button', { name: 'Add step', exact: true }).click();
    await editStep(page, phaseAt(page, 0).locator('[data-step-id]').last(), { title: 'Rejoin', id: 'rejoin', dependsOn: ['alpha'] });
    await page.getByRole('button', { name: 'Add phase' }).click();
    const later = phaseAt(page, 1);
    await later.getByLabel('Phase title').fill('Follow up');
    await later.getByLabel('Phase id').fill('follow-up');
    await editStep(page, later.locator('[data-step-id]').nth(0), { title: 'Beta follow-up', id: 'beta-follow' });
    await stepForm(page).getByLabel('Condition').selectOption('choose');
    await stepForm(page).getByRole('checkbox', { name: /Option B/ }).check();
    await stepForm(page).getByRole('checkbox', { name: /Option A/ }).uncheck();
    await later.getByRole('button', { name: 'Add step', exact: true }).click();
    await editStep(page, later.locator('[data-step-id]').last(), { title: 'Release', id: 'release', type: 'human' });
    await page.getByRole('button', { name: 'Save' }).click();
    await page.getByText('rev 1').waitFor();
    const branchId = new URL(page.url()).searchParams.get('id');
    const saved = (await http('GET', `/api/protocols/${branchId}`)).json.protocol;
    assert.deepEqual(saved.phases[0].steps.map((x) => [x.id, x.when?.options ?? null]), [['choose', null], ['alpha', ['option-a']], ['beta', ['option-b']], ['both', ['option-a', 'option-b']], ['rejoin', null]]);
    assert.deepEqual(saved.phases[1].steps[0].when, { step: 'choose', options: ['option-b'] });
    assert.deepEqual(saved.phases[0].steps.map((x) => x.dependsOn), [[], [], ['alpha'], ['alpha'], ['alpha']], 'cross-column dependencies');
    await page.locator('path[data-from="alpha"][data-to="rejoin"]').waitFor({ state: 'attached' });
    await card(page, 'both').click();
    await shot(page, '18-editor-branch');
    for (const size of [DESKTOP, NARROW, { width: 360, height: 800 }]) {
      await page.setViewportSize(size);
      await assertBranchLayout(page, `branch editor at ${size.width}`);
    }
    await shot(page, '18-editor-branch-360');
    await page.setViewportSize(DESKTOP);
    // A decision whose second option is empty, between steps that depend across it: arrows clear the headers and footers.
    const sparse = await http('POST', '/api/protocols', { name: 'Sparse branch', phases: [{ id: 'only', title: 'Only', steps: [
      { id: 'top', title: 'Top', type: 'freeform', dependsOn: ['alpha'] },
      { id: 'choose', title: 'Choose', type: 'decision', decision: { question: 'Which?', decider: 'human', options: [{ id: 'a', label: 'Option A' }, { id: 'b', label: `Option B ${'x'.repeat(191)}` }] } },
      { id: 'alpha', title: 'Alpha', type: 'freeform', dependsOn: ['choose'], when: { step: 'choose', options: ['a'] } },
      { id: 'rejoin', title: 'Rejoin', type: 'freeform', dependsOn: ['alpha'] },
    ] }] });
    assert.equal(sparse.status, 201, JSON.stringify(sparse.json));
    await page.goto(`${PAGE}/?view=protocol&id=${sparse.json.protocol.id}`);
    await page.locator('path[data-from="choose"][data-to="alpha"]').waitFor({ state: 'attached' });
    for (const size of [DESKTOP, NARROW, { width: 360, height: 800 }]) {
      await page.setViewportSize(size);
      await assertArrowsClear(page, `sparse branch at ${size.width}`);
      // A 200-character option label is cut to one line in its "Add step to" button, its full text kept as the name.
      const footer = page.getByRole('button', { name: `Add step to Option B ${'x'.repeat(191)}`, exact: true });
      const fb = await footer.boundingBox();
      assert.ok(fb.height <= 40, `sparse branch at ${size.width}: the long-label footer is one line (${fb.height}px)`);
    }
    await page.setViewportSize(DESKTOP);
    await shot(page, '18-editor-sparse-branch');
    await page.goto(`${PAGE}/?view=protocol&id=${branchId}`);
    await page.getByText('rev 1').waitFor();
    await phaseAt(page, 1).getByRole('group', { name: 'Branch: Choose' }).getByText('Branches of').waitFor();
    await phaseAt(page, 1).scrollIntoViewIfNeeded();
    await shot(page, '18-editor-cross-phase');
    await g.assertClean('branch editor');

    // 14. Run 1, decided by a human in the page: every column pending, then Option A greys Beta and completes the phase
    const run1 = (await http('POST', '/api/runs', { protocolId: branchId, title: 'Branch run (human)', project: 'demo', conductorSessionId: 'c0nd0001' })).json.run.id;
    await page.goto(`${PAGE}/?view=run&id=${run1}&step=choose`);
    await page.getByRole('heading', { name: 'Branch run (human)' }).waitFor();
    const states = () => runPhase(page, 'decide').locator('[data-branch="choose"] [data-option-id]').evaluateAll((els) => els.map((e) => e.getAttribute('data-column-state')));
    assert.deepEqual(await states(), ['pending', 'pending']);
    assert.equal(await card(page, 'alpha').getAttribute('data-status'), 'pending');
    await assertBranchLayout(page, 'run, pending');
    await shot(page, '19-run-branch-pending');
    await page.setViewportSize({ width: 320, height: 800 });
    await details(page).getByRole('button', { name: 'Record decision' }).scrollIntoViewIfNeeded();
    await assertNoOverflow(page, 'decision form at 320');
    await shot(page, '19-run-branch-decision-form-320');
    await page.setViewportSize(DESKTOP);
    await details(page).getByRole('radio', { name: /Option A/ }).check();
    await details(page).getByLabel('Why').fill('The A channel is ready today.');
    await details(page).getByRole('button', { name: 'Record decision' }).click();
    await until(async () => (await card(page, 'beta').getAttribute('data-status')) === 'skipped', 'Beta skipped');
    assert.deepEqual(await states(), ['chosen', 'skipped']);
    assert.match(await card(page, 'beta').innerText(), /not applicable: Choose chose Option A/);
    assert.equal(await runPhase(page, 'follow-up').locator('[data-step-id="beta-follow"]').getAttribute('data-status'), 'skipped');
    await until(() => fake.prompts().find((r) => /A human decided "Choose"/.test(r.body?.text ?? '')), 'the decision message to the conductor');
    await assertContrast(page, 'skipped card text (light)', { selector: '[data-status=skipped]', min: 4.5 });
    await assertContrast(page, 'skipped card border (light)', { selector: '[data-status=skipped]', prop: 'borderTopColor', min: 3 });
    for (const stepId of ['alpha', 'both', 'rejoin']) await mcp('submit_proof', { runId: run1, stepId, proof: `${stepId} done` , accept: true }, CONDUCTOR);
    await until(async () => (await runPhase(page, 'decide').getAttribute('data-phase-status')) === 'complete', 'Decide complete with Beta skipped');
    await details(page).getByText('Decisions are final.').waitFor();
    assert.equal(await details(page).getByRole('button', { name: 'Reopen step' }).count(), 0, 'a done decision offers no reopen');
    await shot(page, '19-run-branch-decided');
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForFunction(() => document.documentElement.classList.contains('dark'));
    await assertContrast(page, 'skipped card text (dark)', { selector: '[data-status=skipped]', min: 4.5 });
    await assertContrast(page, 'skipped card border (dark)', { selector: '[data-status=skipped]', prop: 'borderTopColor', min: 3 });
    await shot(page, '19-run-branch-decided-dark');
    await page.emulateMedia({ colorScheme: 'light' });
    await page.waitForFunction(() => !document.documentElement.classList.contains('dark'));
    await g.assertClean('human-decided run');

    // 15. Run 2, decided by a worker over MCP and accepted by the conductor: Option B, the reverse; the decision is final
    const workerBody = structuredClone(saved);
    workerBody.phases[0].steps[0].decision.decider = 'worker';
    const workerProto = (await http('POST', '/api/protocols', { name: 'Branching release (worker)', description: '', phases: workerBody.phases })).json.protocol;
    const run2 = (await http('POST', '/api/runs', { protocolId: workerProto.id, title: 'Branch run (worker)', project: 'demo', conductorSessionId: 'c0nd0001' })).json.run.id;
    await page.goto(`${PAGE}/?view=run&id=${run2}&step=choose`);
    await page.getByRole('heading', { name: 'Branch run (worker)' }).waitFor();
    assert.equal(await details(page).getByRole('button', { name: 'Record decision' }).count(), 0, 'a worker decision has no page form');
    await mcp('submit_proof', { runId: run2, stepId: 'choose', option: 'option-b', proof: 'B reaches more users.' }, WORKER);
    await mcp('review_proof', { runId: run2, stepId: 'choose', verdict: 'accept' }, CONDUCTOR);
    await until(async () => (await card(page, 'alpha').getAttribute('data-status')) === 'skipped', 'Alpha skipped');
    assert.deepEqual(await states(), ['skipped', 'chosen']);
    assert.equal(await card(page, 'beta').getAttribute('data-status'), 'open');
    const finalDone = g.expectFailure({ method: 'POST', path: `${PLUGIN_PATH}/api/runs/${run2}/steps/choose/reopen`, status: 409 }); // the refusal this step provokes
    const reopen = await page.evaluate(async (url) => { const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reason: 'change of mind' }) }); return { status: r.status, body: await r.json() }; }, `api/runs/${run2}/steps/choose/reopen`);
    finalDone();
    assert.deepEqual([reopen.status, reopen.body.code], [409, 'DECISION_FINAL']);
    await shot(page, '20-run-branch-worker');
    await g.assertClean('worker-decided run');

    // 21. The board is pinned to the pane bottom, whatever the height of its phases
    // (headless Chromium hides scrollbars by default; ask for them so the pictures show the bar at the board's edge)
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setScrollbarsHidden', { hidden: false });
    const phasesOf = (tallFirst) => Array.from({ length: 6 }, (_, i) => ({
      id: `p${i}`, title: `Phase ${i}`,
      steps: i === 0 && tallFirst
        ? Array.from({ length: 30 }, (_, k) => ({ ...free(`t${k}`, `Tall ${k}`), dependsOn: k === 0 ? [] : [`t${k - 1}`] }))
        : [free(`s${i}a`, `Step ${i}a`), ...(i % 2 ? [free(`s${i}b`, `Step ${i}b`)] : [])],
    }));
    const shortProto = (await http('POST', '/api/protocols', { name: 'Short phases', description: '', phases: phasesOf(false) })).json.protocol;
    const tallProto = (await http('POST', '/api/protocols', { name: 'Tall phase', description: '', phases: phasesOf(true) })).json.protocol;
    const tallRun = (await http('POST', '/api/runs', { protocolId: tallProto.id, title: 'Tall run', project: 'demo', conductorSessionId: 'c0nd0001' })).json.run.id;
    const openEditor = async (id) => {
      await page.goto(`${PAGE}/?view=protocol&id=${id}`);
      await card(page, 's1a').waitFor();
    };

    // Invariant: with short phases the board still runs to the pane bottom (not to its content's bottom).
    await openEditor(shortProto.id);
    const shortM = await assertBoardPinned(page, 'editor, short phases');
    assert.ok(shortM.sh <= shortM.ch + 1, 'short phases need no vertical scroll in the board');
    await shot(page, '21-board-short-phases');

    // Invariant: the board's box does not depend on phase height; a tall phase scrolls inside the board, not <main>.
    await openEditor(tallProto.id);
    await page.locator('path[data-from]').first().waitFor({ state: 'attached' });
    const tallM = await assertBoardPinned(page, 'editor, tall phase');
    for (const k of ['boardTop', 'boardBottom', 'boardHeight', 'boardWidth', 'boardLeft']) assert.ok(Math.abs(tallM[k] - shortM[k]) <= 1, `board ${k} is independent of phase size (${tallM[k]} vs ${shortM[k]})`);
    assert.ok(tallM.sh > tallM.ch, 'the tall phase scrolls vertically inside the board');
    assert.ok(tallM.mainSh <= tallM.mainCh + 1, '<main> does not scroll at 1440x900');
    await shot(page, '22-board-tall-phase');

    // Invariant: arrows live in the scrolled content, so scrolling the board leaves them on their cards.
    await board(page).evaluate((el) => el.scrollTo(el.scrollWidth, el.scrollHeight));
    await arrowsSettled(page, 'tall phase, board scrolled');
    await assertArrows(page, 'tall phase, board scrolled', 29);

    // Invariant: the run tracker shares the layout; a selected step's panel sits beside the board without pushing it.
    await page.goto(`${PAGE}/?view=run&id=${tallRun}`);
    await page.getByRole('heading', { name: 'Tall run' }).waitFor();
    const runM = await assertBoardPinned(page, 'run, no step selected');
    assert.ok(runM.sh > runM.ch && runM.mainSh <= runM.mainCh + 1, 'run: the tall phase scrolls inside the board, <main> does not');
    await page.goto(`${PAGE}/?view=run&id=${tallRun}&step=t3`);
    await page.getByRole('region', { name: 'Trail' }).waitFor();
    const runSel = await assertBoardPinned(page, 'run, step selected');
    for (const k of ['boardTop', 'boardBottom', 'boardHeight', 'boardWidth']) assert.ok(Math.abs(runSel[k] - runM[k]) <= 1, `a selected step does not move the board (${k})`);
    await shot(page, '23-board-tall-phase-run');

    // Invariant: in a pane shorter than header + floor, the floor holds and <main> scrolls to the board's bottom.
    await page.setViewportSize({ width: 1440, height: 300 });
    await openEditor(tallProto.id);
    const low = await assertBoardPinned(page, 'editor at 1440x300');
    assert.ok(low.mainSh > low.mainCh, 'a 300 px pane scrolls <main>');
    await shot(page, '24-board-short-viewport');

    // Invariant: below lg the panel stacks under the board; one line of panel leaves the board to the pane bottom,
    // a tall panel leaves the board its floor with <main> scrolling to the panel.
    for (const width of [375, 320]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`${PAGE}/?view=run&id=${tallRun}`);
      await page.getByRole('heading', { name: 'Tall run' }).waitFor();
      await assertBoardPinned(page, `run at ${width}, no step`, { panelBelow: true });
      await assertNoOverflow(page, `run at ${width}, no step`);
      await assertPanelPlacement(page, `run at ${width}, no step`);
      await page.goto(`${PAGE}/?view=run&id=${tallRun}&step=t3`);
      await page.getByRole('region', { name: 'Trail' }).waitFor();
      await assertBoardPinned(page, `run at ${width}, step`, { panelBelow: true, pinned: false });
      await assertNoOverflow(page, `run at ${width}, step`);
      await assertPanelPlacement(page, `run at ${width}, step`);
      await shot(page, `${width === 375 ? '25' : '26'}-board-${width}`);
    }
    await page.setViewportSize(DESKTOP);
    await g.assertClean('board pinned');

    // 27. Run parameters: declare one in the editor, start a run from the dialog (a refused value, then a valid one),
    // see the parameters and the substituted step title in the run
    await page.goto(`${PAGE}/?view=protocol&id=new`);
    await page.getByLabel('Name', { exact: true }).fill('Fix ticket');
    await page.getByRole('button', { name: 'Add parameter' }).click();
    await page.getByLabel('Parameter 1 id').fill('ticket');
    await page.getByLabel('Parameter 1 label').fill('Ticket');
    await page.getByLabel('Parameter 1 pattern').fill('[A-Z]+-[0-9]+');
    await editStep(page, phaseAt(page, 0).locator('[data-step-id]').nth(0), { title: 'Fix {{ticket}}', id: 'fix' });
    await page.getByRole('button', { name: 'Save' }).click();
    await page.getByText('rev 1').waitFor();
    const paramProto = new URL(page.url()).searchParams.get('id');
    await assertNoOverflow(page, 'editor with parameters');
    await shot(page, '27-editor-params');
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForFunction(() => document.documentElement.classList.contains('dark'));
    await shot(page, '27-editor-params-dark');
    await page.emulateMedia({ colorScheme: 'light' });
    await page.waitForFunction(() => !document.documentElement.classList.contains('dark'));
    // Invariant: the Parameters section (with a row) leaves the board pinned to the pane bottom.
    await openEditor(shortProto.id);
    await page.getByRole('button', { name: 'Add parameter' }).click();
    await assertBoardPinned(page, 'editor with a parameter row');
    await shot(page, '28-editor-params-pinned');

    await page.goto(`${PAGE}/?view=runs&status=active`);
    await page.getByRole('button', { name: 'Start run' }).click();
    const startDialog = page.getByRole('dialog');
    await startDialog.getByLabel('Protocol').selectOption(paramProto);
    await startDialog.getByLabel('Ticket (ticket)').fill('nope');
    const refusedDone = g.expectFailure({ method: 'POST', path: `${PLUGIN_PATH}/api/runs`, status: 400 }); // the refusal this step provokes
    await startDialog.getByRole('button', { name: 'Start run' }).click();
    await startDialog.getByText("param 'ticket' does not match its pattern", { exact: false }).first().waitFor();
    refusedDone();
    assert.ok(await startDialog.getByLabel('Ticket (ticket)').locator('xpath=..').innerText().then((t) => /does not match its pattern/.test(t)), 'the refusal shows at its field');
    await shot(page, '29-start-run-param-refused');
    await startDialog.getByLabel('Ticket (ticket)').fill('AB-12');
    await startDialog.getByRole('button', { name: 'Start run' }).click();
    await page.getByRole('heading', { name: 'Fix ticket' }).waitFor();
    const paramsList = page.getByRole('term').filter({ hasText: 'Ticket' });
    await paramsList.waitFor();
    assert.match(await page.locator('dl[aria-label="Parameters"]').innerText(), /AB-12/);
    assert.match(await card(page, 'fix').innerText(), /Fix AB-12/, 'the step title shows the value');
    await assertNoOverflow(page, 'run with parameters');
    await shot(page, '30-run-params');
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForFunction(() => document.documentElement.classList.contains('dark'));
    await shot(page, '30-run-params-dark');
    await page.emulateMedia({ colorScheme: 'light' });
    await page.waitForFunction(() => !document.documentElement.classList.contains('dark'));
    await g.assertClean('run parameters');
  }, { headless: true, viewport: DESKTOP });
}

let failed = false;
try {
  await main();
  console.log(`golden path OK; screenshots in ${path.relative(process.cwd(), SHOTS)}`);
} catch (e) {
  failed = true;
  console.error(e);
} finally {
  await srv.close();
  await cleanup();
}
process.exit(failed ? 1 : 0);
