import { MESSAGE_TITLE_MAX_CHARS } from './limits.js';

// Text-safety rules for text that reaches a terminal or a conductor's prompt.

// C0/C1 controls except newline and tab, Unicode format controls (Cf: bidi
// overrides, zero-width characters, BOM) and the line/paragraph separators.
const TERMINAL_UNSAFE_RE = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u2028\u2029]|\p{Cf}/gu;

// For MCP text replies and refusal messages. json success replies are not
// passed through this: they carry stored text unchanged.
export const terminalSafe = (text) => String(text).replace(TERMINAL_UNSAFE_RE, '');

// terminalSafe applied to every string inside a refusal's details.
export function scrubDeep(v) {
  if (typeof v === 'string') return terminalSafe(v);
  if (Array.isArray(v)) return v.map(scrubDeep);
  if (v !== null && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scrubDeep(x)]));
  return v;
}

// A title embedded in a conductor message: one line, no control or invisible
// characters, no quotes or brackets that could pose as message structure, cut
// to MESSAGE_TITLE_MAX_CHARS code points (never splitting a surrogate pair).
export function messageTitle(s) {
  const flat = String(s)
    .replace(/\p{Cf}/gu, '')
    .replace(/[\u0000-\u001F\u007F-\u009F\u2028\u2029]/g, ' ')
    .replace(/["\uFF02]/g, "'")
    .replace(/[[\uFF3B]/g, '(')
    .replace(/[\]\uFF3D]/g, ')')
    .replace(/\s+/g, ' ')
    .trim();
  const points = [...flat];
  return points.length > MESSAGE_TITLE_MAX_CHARS ? `${points.slice(0, MESSAGE_TITLE_MAX_CHARS - 1).join('')}…` : flat;
}
