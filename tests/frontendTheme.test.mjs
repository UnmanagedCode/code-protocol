import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { listFiles, listUiCode, read, blankComments, openingTags, attrValue } from './_sourceScan.mjs';

// Host-theme guards: the page loads code-conductor's bridge and theme sheet in the order the host contract
// needs, keeps a standalone fallback covering every token it maps, colours only through those tokens, never
// toggles the theme itself, and names itself "Code Protocol". Read as text: node:test has no DOM.

const html = read('frontend/index.html');
const indexCss = read('frontend/src/index.css');
const fallback = read('frontend/src/cc-theme-fallback.css');
const themeInit = read('frontend/public/theme-init.js');
const manifest = JSON.parse(read('conductor.plugin.json'));

const isTest = (f) => /\.test\.[cm]?[jt]sx?$/.test(f) || f.startsWith('frontend/src/test/');
const isOwn = (f) => !f.startsWith('frontend/src/components/ui/') && !isTest(f);
const srcFiles = (root) => [...listUiCode('frontend/src', root), ...listFiles('frontend/src', ['.css'], root)].filter((f) => !isTest(f));
const featureCode = (root) => listUiCode('frontend/src', root).filter(isOwn);

const MIN_SRC_FILES = 40;
const MIN_FEATURE_CODE = 30;
const MIN_BUTTONS = 20;

test('the scanners read the source tree', () => {
  assert.ok(srcFiles().length >= MIN_SRC_FILES, `read ${srcFiles().length} source files`);
  assert.ok(featureCode().length >= MIN_FEATURE_CODE, `read ${featureCode().length} feature script files`);
});

test('the page, its <title> and the manifest all name it "Code Protocol"', () => {
  assert.match(html, /<title>Code Protocol<\/title>/);
  assert.equal(manifest.name, 'Code Protocol');
  assert.equal(manifest.frontend.navLabel, 'Code Protocol');
  const app = blankComments(read('frontend/src/App.tsx'));
  assert.equal((app.match(/<h1\b/g) ?? []).length, 1);
  assert.match(app, /<h1[^>]*>Code Protocol<\/h1>/);
});

test('<head> opens with the blocking bridge, then the theme sheet, then theme-init.js, then the viewport and title', () => {
  const head = html.match(/<head>([\s\S]*?)<\/head>/)[1];
  const tags = [...head.matchAll(/<(meta|script|link|title)\b[^>]*>/g)].map((m) => m[0]).filter((t) => !/^<meta charset/i.test(t));
  assert.match(tags[0], /^<script src="\.\.\/\.\.\/pluginBridge\.js"/);
  assert.doesNotMatch(tags[0], /\b(defer|async|type\s*=)/);
  assert.match(tags[1], /^<link rel="stylesheet" href="\.\.\/\.\.\/pluginTheme\.css"/);
  assert.match(tags[2], /^<script src="theme-init\.js"/);
  assert.match(tags[3], /^<meta name="viewport"/);
  assert.match(tags[4], /^<title>/);
  assert.match(tags[5], /^<script type="module"[^>]* src="\.\/src\/main\.tsx"/);
});

test('index.html names no root-relative URL, and its two host URLs climb to the host root', () => {
  const urls = [...html.matchAll(/\b(?:src|href)="([^"]*)"/g)].map((m) => m[1]);
  assert.ok(urls.length >= 4);
  assert.deepEqual(urls.filter((u) => u.startsWith('/')), []);
  assert.deepEqual(urls.filter((u) => u.startsWith('../')).sort(), ['../../pluginBridge.js', '../../pluginTheme.css']);
});

test('theme-init.js leaves an embedded page to the bridge and follows the OS theme standalone', () => {
  const code = blankComments(themeInit);
  assert.match(code, /if\s*\(\s*root\.hasAttribute\(\s*'data-cc-theme'\s*\)\s*\)\s*return\s*;/);
  assert.match(code, /matchMedia\(\s*'\(prefers-color-scheme: dark\)'\s*\)/);
  assert.match(code, /classList\.toggle\(\s*'dark'\s*,\s*mq\.matches\s*\)/);
});

// The :root / .dark blocks of the fallback, comments stripped.
const fallbackCode = fallback.replace(/\/\*[\s\S]*?\*\//g, '');
const block = (sel) => {
  const m = fallbackCode.match(new RegExp(`(?:^|[\\s}])${sel.replace('.', '\\.')}\\s*\\{([^}]*)\\}`));
  return m ? m[1] : null;
};
const declared = (body) => new Set([...(body ?? '').matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]));
const ROOT_TOKENS = declared(block(':root'));
const DARK_TOKENS = declared(block('.dark'));

// The cc theme tokens this UI colours with: the names a reader may rely on.
const USED_TOKENS = [
  'background', 'foreground', 'card', 'card-foreground', 'popover', 'popover-foreground', 'primary', 'primary-foreground', 'secondary',
  'secondary-foreground', 'muted', 'muted-foreground', 'accent', 'accent-foreground', 'destructive', 'border', 'input', 'ring', 'success', 'warning', 'info',
];
const themeBlock = indexCss.match(/@theme inline\s*\{([\s\S]*?)\n\}/)[1];
const ALIASES = new Set([...themeBlock.matchAll(/--color-([\w-]+):/g)].map((m) => m[1]));

test('the standalone fallback is one @layer base block holding :root and .dark with the same colour tokens', () => {
  const trimmed = fallbackCode.trim();
  assert.match(trimmed, /^@layer base\s*\{/);
  assert.equal((trimmed.match(/@layer\b/g) ?? []).length, 1);
  assert.ok(ROOT_TOKENS.size > 0 && DARK_TOKENS.size > 0);
  for (const t of ROOT_TOKENS) if (t !== '--radius') assert.ok(DARK_TOKENS.has(t), `${t} missing from the fallback .dark`);
  for (const t of USED_TOKENS) assert.ok(ROOT_TOKENS.has(`--${t}`), `--${t} missing from the fallback :root`);
  assert.ok(ROOT_TOKENS.has('--radius'));
});

test('index.css maps exactly the used colour tokens, each declared by the fallback, and keys dark: on the .dark class', () => {
  assert.deepEqual([...ALIASES].sort(), [...USED_TOKENS].sort());
  for (const a of ALIASES) assert.match(themeBlock, new RegExp(`--color-${a}:\\s*var\\(--${a}\\)`));
  assert.match(indexCss, /@import\s+'tailwindcss';/);
  assert.match(indexCss, /@import\s+'\.\/cc-theme-fallback\.css';/);
  assert.match(indexCss, /@custom-variant dark \(&:is\(\.dark \*\)\);/);
  assert.doesNotMatch(indexCss, /tw-animate-css/);
});

// ---- colours only from tokens ----
const COLOUR_LITERAL = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb|color)\(/;
const PALETTE_UTILITY = /\b(?:bg|text|border|ring|outline|fill|stroke|shadow|from|to|via|decoration|divide|accent|caret)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|black|white)\b/;

/** What a line breaks: `literal colour` and/or `palette utility`. */
const colourHits = (line) => [
  ...(COLOUR_LITERAL.test(line) ? ['literal colour'] : []),
  ...(PALETTE_UTILITY.test(line) ? ['palette utility'] : []),
];

const COLOUR_PREFIXES = ['bg', 'text', 'border', 'ring', 'outline', 'fill', 'stroke', 'accent', 'caret', 'decoration', 'divide', 'from', 'to', 'via', 'shadow'];
// The first segment of the non-colour utilities that share a colour prefix (`text-sm`, `border-t`, `ring-2`, ...).
const NOT_COLOUR = {
  bg: ['none', 'clip', 'gradient', 'linear', 'radial', 'conic', 'cover', 'contain', 'center', 'top', 'bottom', 'left', 'right', 'repeat', 'no', 'fixed', 'local', 'scroll', 'origin', 'blend', 'size', 'position'],
  text: ['xs', 'sm', 'base', 'lg', 'xl', '2xl', '3xl', '4xl', 'left', 'center', 'right', 'justify', 'start', 'end', 'wrap', 'nowrap', 'balance', 'pretty', 'ellipsis', 'clip', 'shadow'],
  border: ['t', 'b', 'l', 'r', 'x', 'y', 's', 'e', 'collapse', 'separate', 'spacing', 'solid', 'dashed', 'dotted', 'double', 'hidden', 'none'],
  ring: ['inset', 'offset'],
  outline: ['none', 'hidden', 'dashed', 'dotted', 'double', 'offset'],
  fill: ['none'],
  stroke: ['none'],
  accent: [],
  caret: [],
  decoration: ['solid', 'double', 'dotted', 'dashed', 'wavy', 'auto', 'from', 'clone', 'slice'],
  divide: ['x', 'y', 'solid', 'dashed', 'dotted', 'double', 'none'],
  from: [], to: [], via: [],
  shadow: ['xs', 'sm', 'md', 'lg', 'xl', '2xl', 'none', 'inner'],
};
const KEYWORDS = new Set(['transparent', 'current', 'inherit']);

/** The colour utilities in `text` whose colour is not a theme token alias, keyword, number or arbitrary value. */
function unknownColourUtilities(text) {
  const out = [];
  for (const m of text.matchAll(/(?<![\w-])((?:[\w[\]&>:*=_()-]+:)*)(-?)(bg|text|border|ring|outline|fill|stroke|accent|caret|decoration|divide|from|to|via|shadow)-([\w.[\]%#-]+)(?:\/[\w.[\]%]+)?(?![\w-])/g)) {
    const [, , , prefix, rest] = m;
    const first = rest.split('-')[0];
    if (/^\d|^\[/.test(rest) || KEYWORDS.has(rest)) continue;
    if (NOT_COLOUR[prefix].includes(first) && !ALIASES.has(rest)) continue;
    if (ALIASES.has(rest)) continue;
    out.push(m[0]);
  }
  return out;
}

/** `file:line: what` for every literal, palette or unknown-token colour in the plugin's own code under `root`. */
function colourOffences(root) {
  const out = [];
  const own = srcFiles(root).filter((f) => isOwn(f) && f !== 'frontend/src/cc-theme-fallback.css');
  for (const f of own) {
    const text = f.endsWith('.css') ? read(f, root).replace(/\/\*[\s\S]*?\*\//g, '') : blankComments(read(f, root));
    text.split('\n').forEach((line, i) => {
      for (const what of colourHits(line)) out.push(`${f}:${i + 1}: ${what}`);
      if (!f.endsWith('.css')) for (const u of unknownColourUtilities(line)) out.push(`${f}:${i + 1}: unknown colour utility ${u}`);
    });
  }
  return { scanned: own.length, out };
}

/** Every `var(--x)` the plugin's own code names (index.css included, the fallback and ui primitives excluded where noted). */
function varsUsed() {
  const names = new Set();
  for (const f of srcFiles().filter((x) => x !== 'frontend/src/cc-theme-fallback.css')) {
    const text = f.endsWith('.css') ? read(f).replace(/\/\*[\s\S]*?\*\//g, '') : blankComments(read(f));
    for (const m of text.matchAll(/var\(\s*(--[\w-]+)/g)) names.add(m[1]);
  }
  return names;
}

test('no literal or palette colour, and no colour utility off the theme tokens, in the plugin’s own frontend code', () => {
  const { scanned, out } = colourOffences();
  assert.ok(scanned >= MIN_FEATURE_CODE, `scanned ${scanned}`);
  assert.deepEqual(out, []);
});

test('every var(--x) the source names is a declared cc token, a Tailwind internal, or the spacing scale', () => {
  const used = varsUsed();
  assert.ok(used.size >= 20, `found only ${used.size} var() names`);
  for (const v of used) {
    const ok = ROOT_TOKENS.has(v) || /^--tw-/.test(v) || v === '--spacing' || /^--(?:font|radius)-/.test(v);
    assert.ok(ok, `${v} is neither a fallback token nor a Tailwind internal`);
  }
});

// Gated: with CC_THEME_TOKENS=<cc's web/src/themeTokens.css>, every token the UI uses exists in cc's own file.
const CC_TOKENS = process.env.CC_THEME_TOKENS;
test('every token the UI uses is declared by cc’s themeTokens.css', { skip: CC_TOKENS ? false : 'set CC_THEME_TOKENS to cc’s web/src/themeTokens.css to run' }, () => {
  const cc = new Set([...fs.readFileSync(CC_TOKENS, 'utf8').matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]));
  for (const t of [...USED_TOKENS.map((x) => `--${x}`), '--radius']) assert.ok(cc.has(t), `${t} missing from cc`);
  for (const v of varsUsed()) if (!/^--tw-|^--spacing$|^--(?:font|radius)-/.test(v)) assert.ok(cc.has(v), `${v} missing from cc`);
});

// ---- no theme toggle of our own ----
const TOGGLES = [
  { what: 'writes the dark class', re: /classList\s*\.\s*\w+\(\s*['"`]dark['"`]/ },
  { what: 'writes data-cc-theme', re: /setAttribute\(\s*['"`]data-cc-theme/ },
  { what: 'sets the dark class', re: /className\s*=\s*['"`][^'"`]*\bdark\b/ },
];
function toggleOffences(root) {
  const out = [];
  for (const f of [...listUiCode('frontend/src', root).filter((x) => !isTest(x)), ...listFiles('frontend/index.html', ['.html'], root)]) {
    const code = f.endsWith('.html') ? read(f, root) : blankComments(read(f, root));
    for (const { what, re } of TOGGLES) if (re.test(code)) out.push(`${f}: ${what}`);
  }
  return out;
}
test('nothing but theme-init.js writes the dark class or data-cc-theme: no theme toggle of our own', () => {
  assert.deepEqual(toggleOffences(), []);
});

/** Buttons in feature code with no explicit type (a bare button submits any enclosing form). */
function buttonOffences(root) {
  const out = [];
  let buttons = 0;
  for (const f of featureCode(root)) {
    for (const tag of openingTags(blankComments(read(f, root)), ['Button', 'button'])) {
      buttons++;
      const type = attrValue(tag.attrs, 'type');
      if (typeof type !== 'string' || type === '') out.push(`${f}: <${tag.name}> has no explicit type`);
    }
  }
  return { buttons, out };
}
test('every button in feature code states its type', () => {
  const { buttons, out } = buttonOffences();
  assert.deepEqual(out, []);
  assert.ok(buttons >= MIN_BUTTONS, `found only ${buttons} buttons`);
});

// Known-bad samples, at least one per alternative of each pattern, run through the same checks the scan uses.
const COLOUR_BAD = [
  "const c = '#f00'", "const c = '#ff0000'", "const c = '#ff000080'", 'rgb(1 2 3)', 'rgba(1, 2, 3, .5)', 'hsl(1 2% 3%)',
  'hsla(1, 2%, 3%, .5)', 'oklch(0.5 0.1 30)', 'oklab(0.5 0.1 0.1)', 'lab(50% 0 0)', 'lch(50% 0 0)', 'hwb(0 0% 0%)', 'color(srgb 1 0 0)',
];
const PALETTE_BAD = [
  'bg-slate-100', 'text-gray-500', 'border-zinc-200', 'ring-neutral-300', 'outline-stone-400', 'fill-red-500',
  'stroke-orange-600', 'shadow-amber-700', 'from-yellow-800', 'to-lime-900', 'via-green-50', 'decoration-emerald-100',
  'divide-teal-200', 'accent-cyan-300', 'caret-sky-400', 'bg-blue-500', 'bg-indigo-500', 'bg-violet-500', 'bg-purple-500',
  'bg-fuchsia-500', 'bg-pink-500', 'bg-rose-500', 'bg-black', 'text-white',
];
// A name no theme token has: `destructive-foreground` is cc's missing token, the classic slip.
const UNKNOWN_BAD = ['text-destructive-foreground', 'bg-brand', 'border-sidebar', 'ring-plan', 'dark:hover:bg-surface/50', 'fill-danger', 'text-warning-foreground'];
const TOGGLE_BAD = [
  ["document.documentElement.classList.toggle('dark')", 'writes the dark class'],
  ['root.classList.add("dark")', 'writes the dark class'],
  ["root.setAttribute('data-cc-theme', 'dark')", 'writes data-cc-theme'],
  ['<html className="dark">', 'sets the dark class'],
];
const CLEAN = ['bg-card text-muted-foreground border-t', 'text-sm text-center border-input hover:bg-accent/50 dark:bg-input/30', 'ring-[3px] ring-ring shadow-xs outline-none bg-foreground/40', 'text-primary-foreground bg-destructive', 'href="#"', '#root', 'text-xs text-destructive border-transparent'];

test('every theme rule still flags each of its known-bad samples, alternative by alternative, and passes the clean shapes', () => {
  const missed = [];
  let flagged = 0;
  for (const line of COLOUR_BAD) (colourHits(line).includes('literal colour') ? flagged++ : missed.push(`literal colour: ${line}`));
  for (const line of PALETTE_BAD) (colourHits(line).includes('palette utility') ? flagged++ : missed.push(`palette utility: ${line}`));
  for (const line of UNKNOWN_BAD) (unknownColourUtilities(line).length === 1 ? flagged++ : missed.push(`unknown colour utility: ${line}`));
  for (const [code, what] of TOGGLE_BAD) (TOGGLES.some((t) => t.what === what && t.re.test(code)) ? flagged++ : missed.push(`${what}: ${code}`));
  assert.deepEqual(missed, []);
  assert.equal(flagged, COLOUR_BAD.length + PALETTE_BAD.length + UNKNOWN_BAD.length + TOGGLE_BAD.length);
  for (const ok of CLEAN) {
    assert.deepEqual(colourHits(ok), [], ok);
    assert.deepEqual(unknownColourUtilities(ok), [], ok);
  }
});

test('the theme guards read every script type the bundle can contain', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'code-protocol-theme-'));
  const FIXTURE = {
    'frontend/index.html': '<!doctype html>',
    'frontend/src/lib/palette.js': "export const red = '#ff0000';",
    'frontend/src/Tile.jsx': 'export const T = () => <p className="bg-red-500">x</p>;',
    'frontend/src/Mute.tsx': 'export const M = () => <p className="text-destructive-foreground">x</p>;',
    'frontend/src/theme.mjs': "document.documentElement.classList.toggle('dark');",
    'frontend/src/Save.jsx': 'export const S = () => <Button>Save</Button>;',
    'frontend/src/components/ui/button.tsx': "export const ink = '#000000';",
    'frontend/src/Ok.test.tsx': "export const ink = '#000000';",
  };
  try {
    for (const [rel, text] of Object.entries(FIXTURE)) {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), text);
    }
    assert.deepEqual(colourOffences(root).out.sort(), [
      'frontend/src/Mute.tsx:1: unknown colour utility text-destructive-foreground',
      'frontend/src/Tile.jsx:1: palette utility',
      'frontend/src/Tile.jsx:1: unknown colour utility bg-red-500',
      'frontend/src/lib/palette.js:1: literal colour',
    ]);
    assert.deepEqual(toggleOffences(root), ['frontend/src/theme.mjs: writes the dark class']);
    assert.deepEqual(buttonOffences(root).out, ['frontend/src/Save.jsx: <Button> has no explicit type']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
