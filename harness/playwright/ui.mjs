// Selectors by role, aria-label and data-* (never class names), and the strict page guard.

export const phase = (page, title) => page.getByRole('region', { name: `Phase: ${title}`, exact: true });
export const phaseAt = (page, i) => page.locator('section[data-phase-id]').nth(i);
export const card = (page, stepId) => page.locator(`[data-step-id="${stepId}"]`);
export const board = (page) => page.getByRole('group', { name: 'Phases', exact: true });
export const details = (page) => page.getByRole('complementary', { name: 'Step details' });
export const stepForm = (page) => page.getByRole('form', { name: /^Step:/ });
export const runPhase = (page, id) => page.locator(`section[data-phase-id="${id}"]`);

/** Polls `fn` until it returns a truthy value or `ms` passes. */
export async function until(fn, what, ms = 8000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/**
 * Watches a page and records every problem: a response with status >= 400, a failed request, a console
 * error, a page error, a CSP violation (a `securitypolicyviolation` event in window.__csp, and the console
 * error Chromium logs for one). `assertClean(label)` throws on any.
 * Tolerated: the `api/events` EventSource aborted by a navigation (`net::ERR_ABORTED`, resource type
 * `eventsource`), and what a step declares with `expectFailure`.
 */
export async function guard(page) {
  const problems = [];
  const expectations = new Set();
  await page.addInitScript(() => {
    window.__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  const pathOf = (url) => new URL(url).pathname;
  page.on('response', (r) => {
    if (r.status() < 400) return;
    const hit = [...expectations].find((x) => x.method === r.request().method() && x.path === pathOf(r.url()) && x.status === r.status());
    if (hit) { hit.seen++; return; }
    problems.push(`${r.status()} ${r.request().method()} ${r.url()}`);
  });
  page.on('requestfailed', (r) => {
    const error = r.failure()?.errorText ?? 'failed';
    // Navigating away tears the live-updates stream down; that is the browser, not a defect.
    if (r.resourceType() === 'eventsource' && pathOf(r.url()).endsWith('/api/events') && error === 'net::ERR_ABORTED') return;
    problems.push(`${r.method()} ${r.url()} ${error}`);
  });
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    const url = m.location()?.url ?? '';
    if (/Content Security Policy/i.test(text)) { problems.push(`CSP: ${text}`); return; }
    // Chromium's console twin of an expected response ("Failed to load resource: … status of 409").
    if ([...expectations].some((x) => url && pathOf(url) === x.path && text.includes(`status of ${x.status}`))) return;
    problems.push(`console: ${text} (${url})`);
  });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  return {
    /**
     * Declares that the step provokes one `method` response with `status` for exactly `path` (a URL pathname).
     * Returns `done()`, which closes the window and throws unless exactly one such response was seen.
     * A second match counts as a problem; anything else stays one.
     */
    expectFailure({ method, path, status }) {
      const x = { method, path, status, seen: 0 };
      expectations.add(x);
      return () => {
        expectations.delete(x);
        if (x.seen !== 1) throw new Error(`expected ${status} ${method} ${path} to happen exactly once, saw ${x.seen}${x.seen === 0 ? ': did not happen' : ''}`);
      };
    },
    async assertClean(label) {
      const csp = await page.evaluate(() => window.__csp ?? []);
      const all = [...problems, ...csp.map((c) => `securitypolicyviolation: ${c}`)];
      if (all.length > 0) throw new Error(`${label}: ${all.join('; ')}`);
    },
  };
}

/**
 * Fails when a colour has less than `min`:1 contrast against its effective background (every ancestor's
 * background composited, the element's own included, so tinted pills are measured as drawn).
 * Text mode (default): the text of badges, alerts and status lines, at least 4.5:1.
 * Border mode (`{ selector, prop: 'borderTopColor', min: 3 }`): the border of the matching elements.
 */
export async function assertContrast(page, label, { selector, prop = 'color', min = 4.5 } = {}) {
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))));
  const low = await page.evaluate(({ sel, colourProp, limit }) => {
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    const paint = (css) => {
      ctx.fillStyle = '#010203';
      ctx.fillStyle = css;
      if (ctx.fillStyle === '#010203' && css !== '#010203') throw new Error(`unparseable colour ${css}`);
      ctx.fillRect(0, 0, 1, 1);
    };
    const pixel = () => [...ctx.getImageData(0, 0, 1, 1).data];
    const lum = ([r, g, b]) => { const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
    const out = [];
    const els = document.querySelectorAll(sel ?? '[data-slot=badge], [data-slot=alert], [data-slot=alert] *, [role=status]');
    if (sel && els.length === 0) return [`no element matches ${sel}`];
    for (const el of els) {
      if (!sel && ![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
      const chain = [];
      for (let e = el; e; e = e.parentElement) chain.unshift(e);
      ctx.clearRect(0, 0, 1, 1);
      paint('#ffffff');
      for (const e of chain) paint(getComputedStyle(e).backgroundColor);
      const bg = pixel();
      paint(`rgb(${bg[0]} ${bg[1]} ${bg[2]})`);
      paint(getComputedStyle(el)[colourProp]);
      const fg = pixel();
      const [a, b] = [lum(fg), lum(bg)];
      const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      if (ratio < limit) out.push(`${ratio.toFixed(2)}:1 "${el.textContent.trim().slice(0, 30)}"`);
    }
    return out;
  }, { sel: selector, colourProp: prop, limit: min });
  if (low.length > 0) throw new Error(`${label}: low contrast: ${low.join('; ')}`);
}
