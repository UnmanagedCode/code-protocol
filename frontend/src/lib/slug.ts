// Phase, step and item ids: lowercase [a-z0-9-], at most 40 chars, starting alphanumeric (SLUG_RE in src/ids.js).
export const SLUG_MAX = 40;

/** A valid, unused id for `text`; `taken` is every id in its scope. `fallback` names an empty result. */
export function slugify(text: string, taken: ReadonlySet<string>, fallback = 'step'): string {
  let base = text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, SLUG_MAX)
    .replace(/-+$/g, '');
  if (!base) base = fallback;
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const candidate = base.slice(0, SLUG_MAX - suffix.length).replace(/-+$/g, '') + suffix;
    if (!taken.has(candidate)) return candidate;
  }
}
