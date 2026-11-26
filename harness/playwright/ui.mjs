// Selectors by role, aria-label and data-* (never class names), and the console/CSP guard.

// cc's two host URLs 404 when the page is served standalone, and the browser refuses their MIME type.
const HOST_URLS = /\/plugin(?:Bridge\.js|Theme\.css)$/;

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
 * Watches a page: CSP violations (a `securitypolicyviolation` event recorded in window.__csp, and the
 * console error Chromium logs for one) and console errors other than the host URLs' standalone failures.
 * `assertClean(label)` throws on any.
 */
export async function guard(page) {
  const problems = [];
  const allowed = new Set();
  await page.addInitScript(() => {
    window.__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    const url = m.location()?.url ?? '';
    if (/Content Security Policy/i.test(text)) { problems.push(`CSP: ${text}`); return; }
    if (HOST_URLS.test(url) || (/MIME type/.test(text) && /plugin(?:Bridge\.js|Theme\.css)/.test(text))) return;
    if ([...allowed].some((re) => re.test(text))) return;
    problems.push(`console: ${text} (${url})`);
  });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  return {
    /** Tolerates console errors matching `re` (a refusal the step provokes on purpose) until the returned function is called. */
    allow(re) { allowed.add(re); return () => allowed.delete(re); },
    async assertClean(label) {
      const csp = await page.evaluate(() => window.__csp ?? []);
      const all = [...problems, ...csp.map((c) => `securitypolicyviolation: ${c}`)];
      if (all.length > 0) throw new Error(`${label}: ${all.join('; ')}`);
    },
  };
}
