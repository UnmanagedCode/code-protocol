import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MESSAGE_TITLE_MAX_CHARS } from '../src/limits.js';
import { messageTitle, scrubDeep, terminalSafe } from '../src/sanitize.js';

const ch = (...codes) => String.fromCharCode(...codes);
const ESC = ch(0x1b);
const RLO = ch(0x202e); // right-to-left override (Cf)
const ZWSP = ch(0x200b); // zero-width space (Cf)
const BOM = ch(0xfeff); // byte-order mark (Cf)
const LSEP = ch(0x2028);
const PSEP = ch(0x2029);
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

test('terminalSafe strips C0/C1 controls, Unicode format controls and line/paragraph separators, keeping newline and tab', () => {
  const input = `a${ESC}[31mb${ch(0x9b)}c\n\td${RLO}e${ZWSP}f${BOM}g${LSEP}h${PSEP}i${ch(0x0d)}`;
  assert.equal(terminalSafe(input), 'a[31mbc\n\tdefghi');
});

test('scrubDeep makes every string inside nested details terminal-safe and leaves other values alone', () => {
  assert.deepEqual(scrubDeep({ a: `x${ESC}y`, b: [`${RLO}z`, 3, null], c: { d: true } }), { a: 'xy', b: ['z', 3, null], c: { d: true } });
});

test('messageTitle removes invisible format controls, flattens separators and folds fullwidth quotes and brackets like ASCII ones', () => {
  const t = messageTitle(`Ship${ZWSP}${RLO} it${LSEP}${ch(0xff3b)}code-protocol${ch(0xff3d)} ${ch(0xff02)}x${ch(0xff02)}${BOM}`);
  assert.equal(t, "Ship it (code-protocol) 'x'");
});

test('messageTitle truncates on code points and never splits a surrogate pair, with an emoji at the cap', () => {
  const emoji = String.fromCodePoint(0x1f600);
  for (let pad = MESSAGE_TITLE_MAX_CHARS - 4; pad <= MESSAGE_TITLE_MAX_CHARS; pad++) {
    const t = messageTitle('x'.repeat(pad) + emoji.repeat(6));
    assert.equal([...t].length, MESSAGE_TITLE_MAX_CHARS, `pad ${pad}`);
    assert.doesNotMatch(t, LONE_SURROGATE, `pad ${pad}`);
    assert.ok(t.endsWith('…'));
  }
  const exact = 'x'.repeat(MESSAGE_TITLE_MAX_CHARS - 1) + emoji;
  assert.equal(messageTitle(exact), exact, 'a title of exactly the cap in code points is kept whole');
});
