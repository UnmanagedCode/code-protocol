import { describe, expect, it } from 'vitest';
import { slugify } from './slug.ts';

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;

// Invariant: generated ids are unique within their scope and stay valid for any title.
describe('slugify', () => {
  it.each([
    ['Write the design!', 'write-the-design'],
    ['', 'step'],
    ['   ', 'step'],
    ['Ünïcödé café', 'unicode-cafe'],
    ['日本語', 'step'],
    ['--lead and trail--', 'lead-and-trail'],
    ['a'.repeat(100), 'a'.repeat(40)],
    ['x '.repeat(50), 'x-'.repeat(19) + 'x'],
  ])('%j becomes a valid id', (title, expected) => {
    const id = slugify(title, new Set());
    expect(id).toBe(expected);
    expect(id).toMatch(SLUG_RE);
  });

  it('never returns an id in use, suffixing -2, -3, … and keeping the 40-char limit', () => {
    const taken = new Set<string>();
    const ids: string[] = [];
    for (let i = 0; i < 12; i++) { const id = slugify('Same title', taken); taken.add(id); ids.push(id); }
    expect(new Set(ids).size).toBe(12);
    expect(ids.slice(0, 3)).toEqual(['same-title', 'same-title-2', 'same-title-3']);
    const long = 'a'.repeat(40);
    const a = slugify(long, new Set([long]));
    expect(a).toMatch(SLUG_RE);
    expect(a).not.toBe(long);
    expect(slugify('x', new Set(['x']), 'item')).toBe('x-2');
    expect(slugify('', new Set(), 'item')).toBe('item');
  });
});
