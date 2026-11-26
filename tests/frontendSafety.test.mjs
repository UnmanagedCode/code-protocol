import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { listFiles, listUiCode, read, blankComments, openingTags, hasSpread, UI_CODE_EXTS } from './_sourceScan.mjs';

// DOM-safety guards over the UI's product source. A plugin page is same-origin with code-conductor and
// unsandboxed, so user- or model-written content must only ever reach the DOM as text: no raw-HTML
// sinks, no data-built link or style, no root-relative API URL (it would reach cc's API), one fetch site,
// one EventSource site, no history entries, no style-injecting or markdown library. Comments are blanked
// first, so prose may name what code may not use. Test files and src/test/ (which must name hostile
// payloads) are not product code and are not scanned. Each rule runs over the real tree and over a
// fixture tree that breaks it, so a rule (or file type) the scan silently stops covering fails here.

/** `word` as a regex source matching it in any letter case (HTML attribute names fold case). */
const anyCase = (word) => [...word].map((c) => (/[a-z]/i.test(c) ? `[${c.toLowerCase()}${c.toUpperCase()}]` : c)).join('');
const URL_ATTRS = ['href', 'src', 'srcSet', 'action', 'formAction', 'xlinkHref'].map(anyCase).join('|');

const RULES = [
  {
    name: 'raw-HTML, eval, history or cross-frame sink',
    re: /\binnerHTML\b|\bouterHTML\b|\binsertAdjacentHTML\b|document\.write|dangerouslySetInnerHTML|\beval\s*\(|new\s+Function\b|\bDOMParser\b|createContextualFragment|\bsetAttribute\s*\(|\bsetAttributeNS\s*\(|\binsertAdjacentElement\s*\(|location\.hash\s*=|\bpushState\b|window\.parent\b|\bparent\s*\.\s*postMessage|document\s*\.\s*cookie|\blocation\s*\.\s*(?:href|assign|replace)\s*(?:\|\||\?\?)?=|\blocation\s*\.\s*(?:assign|replace)\s*\(|\b(?:window|document|self|top|globalThis)\s*\.\s*location\s*(?:\|\||\?\?)?=(?![=>])/,
    bad: [
      'el.innerHTML = html', 'el.outerHTML = html', "el.insertAdjacentHTML('beforeend', h)", 'document.write(h)',
      '<div dangerouslySetInnerHTML={{ __html: h }} />', 'eval(code)', "new Function('return 1')", 'new DOMParser()',
      'range.createContextualFragment(h)', "el.setAttribute('href', u)", "el.setAttributeNS(null, 'href', u)", "el.insertAdjacentElement('afterend', n)",
      "location.hash = '#x'", "history.pushState(null, '', u)", 'window.parent.postMessage(m)', 'parent.postMessage(m, o)', 'const c = document.cookie',
      'location.href = u', 'location.assign(u)', 'window.location.replace (u)', 'window.location = u', 'document.location=u',
    ],
  },
  {
    name: 'expression-built link, source or form target',
    re: new RegExp(String.raw`\b(?:${URL_ATTRS})\s*=\s*\{`),
    bad: ['<a href={u}>', '<img src={u} />', '<img srcSet={u} />', '<form action={u}>', '<button formAction={u}>', '<use xlinkHref={u} />', '<a HREF={u}>', '<img SRC={u} />'],
  },
  {
    // Elements are built only as JSX, where the attribute rules can read them.
    name: 'element built or URL set outside JSX',
    re: /\b(?:createElement|cloneElement|jsxs?|jsxDEV)\b|react\/jsx-(?:dev-)?runtime|\.\s*(?:href|src|srcset|action|formAction)\s*=(?![=>])/i,
    bad: [
      "React.createElement('a', { href: u })", "document.createElement('a')", 'cloneElement(el, { href: u })', "jsx('a', { href: u })",
      "import { jsx as h } from 'react/jsx-runtime';", 'ref.current.href = u', 'img.src = u', 'form.action = u', 'a . HREF = u',
    ],
  },
  {
    // The CSP allows no inline style: no style attribute or element, key or .style access, by any route.
    name: 'a style by any route (attribute, <style>, a style key, .style access)',
    re: /\bstyle\s*=\s*[{"'`]|<style\b|createElement\(\s*['"`]style['"`]|(?<![\w$-])style\s*\??\s*:|['"`]style['"`]\s*:|\.style\b|\[\s*['"`]style['"`]\s*\]/i,
    bad: [
      '<p style={{ color: c }} />', '<p style="color:red">', "<p style='color:red'>", '<style>p{}</style>', "document.createElement('style')",
      "React.createElement('div', { style: v })", 'const p = { style: v }', 'el.style = v', 'el.style.color = v', "el['style'] = v",
      'type P = { style?: string }', '<STYLE>p{}</STYLE>', '<p STYLE="color:red">',
    ],
  },
  {
    name: 'root-relative /api literal',
    re: /['"`]\/api\b/,
    bad: ["fetch('/api/x')", 'fetch("/api/x")', 'fetch(`/api/${p}`)'],
  },
  {
    // A library that injects a stylesheet breaks the CSP; a markdown or HTML renderer turns content into markup.
    name: 'a style-injecting, markdown or HTML-rendering import',
    re: /(?:\bfrom|\bimport|@import|\brequire)\s*\(?\s*['"](?:radix-ui|@radix-ui\/[^'"]*|sonner|tw-animate-css|marked|markdown-it|react-markdown|remark[^'"]*|rehype[^'"]*|dompurify|sanitize-html|showdown|snarkdown|micromark[^'"]*|mdast[^'"]*|html-react-parser)['"]/,
    bad: [
      "import { Dialog } from 'radix-ui';", "import * as D from '@radix-ui/react-dialog';", "import { toast } from 'sonner';", "import 'tw-animate-css';",
      "import { marked } from 'marked';", "import md from 'markdown-it';", "import Markdown from 'react-markdown';", "import { remark } from 'remark';",
      "import rehypeRaw from 'rehype-raw';", "import DOMPurify from 'dompurify';", "import parse from 'html-react-parser';",
      "@import 'tw-animate-css';", "const m = require('marked');", "const d = await import('radix-ui');",
    ],
  },
];
// One permitted site each, repo-relative.
const ONLY_IN = [
  { name: 'fetch call', re: /\bfetch\s*\(/, home: 'frontend/src/lib/api.ts', bad: ['fetch(url)', 'await fetch (url, init)'] },
  { name: 'EventSource', re: /\bnew\s+EventSource\b/, home: 'frontend/src/lib/sse.ts', bad: ["new EventSource('api/events')", 'new  EventSource (u)'] },
];

/** How many JSX opening tags in `text` spread props (`{...x}`), and how many tags were read. */
function spreads(text) {
  const tags = openingTags(text);
  return { tags: tags.length, spread: tags.filter((t) => hasSpread(t.attrs)).length };
}
const SPREAD_BAD = ['<div {...p} />', '<Card id="a" {...rest}>x</Card>', '<Input { ...props } value={v} />'];
const ANCHOR_BAD = ['<a href="https://x.test">x</a>', '<a>x</a>', '<A href="#">x</A>'];
/** Anchors in `text`: the UI has none (in-app navigation is a <button>), so any is an offence. */
const anchors = (text) => openingTags(text, ['a', 'A']).length;

const isTestFile = (f) => /\.test\.[cm]?[jt]sx?$/.test(f) || f.startsWith('frontend/src/test/');
/** The product files the guards read under `root`: index.html, public/ (scripts, HTML, CSS: Vite copies them to the served dist root) and src/ (every script type, plus CSS), tests aside. */
function uiFiles(root) {
  return [
    ...listFiles('frontend/index.html', ['.html'], root),
    ...listUiCode('frontend/public', root),
    ...listFiles('frontend/public', ['.html', '.css'], root),
    ...listUiCode('frontend/src', root),
    ...listFiles('frontend/src', ['.css'], root),
  ].filter((f) => !isTestFile(f));
}
const isFeatureCode = (f) => f.startsWith('frontend/src/') && !f.startsWith('frontend/src/components/ui/') && !f.endsWith('.css');

/** `file: rule` for every rule a file under `root` breaks, and how many JSX tags the feature-code rules read. */
function scan(root) {
  const out = [];
  let tags = 0;
  for (const f of uiFiles(root)) {
    const text = f.endsWith('.html') || f.endsWith('.css') ? read(f, root) : blankComments(read(f, root));
    for (const { name, re } of RULES) if (re.test(text)) out.push(`${f}: ${name}`);
    for (const { name, re, home } of ONLY_IN) if (re.test(text) && f !== home) out.push(`${f}: ${name}`);
    if (!f.endsWith('.html') && !f.endsWith('.css') && anchors(text) > 0) out.push(`${f}: an <a> element`);
    if (!isFeatureCode(f)) continue;
    const n = spreads(text);
    tags += n.tags;
    if (n.spread) out.push(`${f}: JSX spread props`);
  }
  return { out, tags };
}

// Sized well under the real counts; a scanner reading nothing would pass everything.
const MIN_FILES = 40;
const MIN_FEATURE_JSX_TAGS = 150;

test('the scan reads the UI source', () => {
  const files = uiFiles(undefined);
  assert.ok(files.length >= MIN_FILES, `scanned only ${files.length} files`);
  for (const f of ['frontend/src/App.tsx', 'frontend/src/lib/api.ts', 'frontend/src/lib/sse.ts', 'frontend/public/theme-init.js', 'frontend/index.html']) assert.ok(files.includes(f), f);
  assert.ok(!files.some(isTestFile), 'test files are not product code');
});

// Vite copies everything under frontend/public to the served dist root, so every file there must be of a type the scan reads.
const SCANNED_PUBLIC = [...UI_CODE_EXTS, '.html', '.css'];
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(path.join(dir, d.name)) : [path.join(dir, d.name)]));
/** The files under `<root>/frontend/public` whose extension the scan does not read. */
const unscannedPublic = (root) => {
  const dir = path.join(root, 'frontend', 'public');
  return fs.existsSync(dir) ? walk(dir).filter((f) => !SCANNED_PUBLIC.includes(path.extname(f))).map((f) => path.relative(root, f)) : [];
};

test('frontend/public holds only file types the scan reads', () => {
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
  const real = walk(path.join(root, 'frontend', 'public'));
  assert.ok(real.some((f) => f.endsWith('theme-init.js')), 'enumerated the real public/ directory');
  assert.deepEqual(unscannedPublic(root), []);
  const fake = fs.mkdtempSync(path.join(os.tmpdir(), 'code-protocol-public-'));
  try {
    fs.mkdirSync(path.join(fake, 'frontend', 'public', 'sub'), { recursive: true });
    for (const f of ['a.js', 'b.mts', 'c.tsx', 'd.html', 'e.css', 'sub/logo.svg', 'f.webmanifest']) fs.writeFileSync(path.join(fake, 'frontend', 'public', f), '');
    assert.deepEqual(unscannedPublic(fake).sort(), ['frontend/public/f.webmanifest', 'frontend/public/sub/logo.svg']);
  } finally {
    fs.rmSync(fake, { recursive: true, force: true });
  }
});

test('the real UI source breaks no DOM-safety rule', () => {
  const { out, tags } = scan(undefined);
  assert.deepEqual(out, []);
  assert.ok(tags >= MIN_FEATURE_JSX_TAGS, `the spread rule read only ${tags} JSX tags in feature code`);
});

test('fetch and EventSource each still have their one site', () => {
  for (const { re, home } of ONLY_IN) assert.match(blankComments(read(home)), re, home);
});

// Counted at the check: every known-bad sample must be flagged by the very test the scan applies.
test('every rule still flags each of its known-bad samples, alternative by alternative', () => {
  const missed = [];
  let flagged = 0;
  for (const { name, re, bad } of [...RULES, ...ONLY_IN]) {
    for (const sample of bad) (re.test(sample) ? flagged++ : missed.push(`${name}: ${sample}`));
  }
  for (const sample of SPREAD_BAD) (spreads(sample).spread === 1 ? flagged++ : missed.push(`JSX spread props: ${sample}`));
  for (const sample of ANCHOR_BAD) (anchors(sample) === 1 ? flagged++ : missed.push(`an <a> element: ${sample}`));
  assert.deepEqual(missed, []);
  const total = [...RULES, ...ONLY_IN].reduce((n, r) => n + r.bad.length, SPREAD_BAD.length + ANCHOR_BAD.length);
  assert.equal(flagged, total);
  assert.ok(RULES.every((r) => r.bad.length > 0) && ONLY_IN.every((r) => r.bad.length > 0), 'every rule has a sample');
});

// A fixture tree: one file per script type the bundle can contain, each breaking a rule; plus the shapes that must NOT
// trip one (a comment, a spread inside the copied components/ui/, `font-style` in CSS, a test file naming a payload).
const FIXTURE = {
  'frontend/index.html': '<!doctype html><div style="x"></div>',
  'frontend/public/boot.js': 'document.write("<b>x</b>");',
  'frontend/public/page.html': '<!doctype html><p style="color:red">x</p>',
  'frontend/public/inject.css': '@import \'tw-animate-css\';',
  'frontend/src/lib/x.js': 'export const put = (el, html) => { el.innerHTML = html; };',
  'frontend/src/lib/y.mjs': "export const u = '/api/board';",
  'frontend/src/lib/nav.mts': 'export const go = (u: string) => { location.assign(u); };',
  'frontend/src/lib/cookie.cts': 'export const c = () => document.cookie;',
  'frontend/src/lib/legacy.cjs': "module.exports = (el, h) => el.insertAdjacentHTML('beforeend', h);",
  'frontend/src/lib/hist.ts': "export const push = (u: string) => history.pushState(null, '', u);",
  'frontend/src/View.jsx': 'export const V = ({ u }) => <a href={u}>x</a>;',
  'frontend/src/Card.tsx': 'export const C = () => <p>{fetch("api/x")}</p>;',
  'frontend/src/Live.ts': "export const s = new EventSource('api/events');",
  'frontend/src/Md.tsx': "import Markdown from 'react-markdown';\nexport const M = ({ t }) => <Markdown>{t}</Markdown>;",
  'frontend/src/Toast.tsx': "import { toast } from 'sonner';\nexport const T = () => toast('x');",
  'frontend/src/clean.ts': '// innerHTML in a comment is prose, not code\nexport const ok = 1;',
  'frontend/src/Styled.jsx': "export const S = (v) => React.createElement('div', { style: v.css });",
  'frontend/src/lib/paint.js': 'export const paint = (el, v) => { el.style = v; };',
  'frontend/src/Spread.tsx': 'export const P = (p: object) => <div className="x" {...p} />;',
  'frontend/src/components/ui/slot.tsx': 'export const Slot = (p: object) => <span {...p} />;',
  'frontend/src/styles.css': '.x { font-style: italic; }\n.y { FONT-STYLE: normal; }',
  // Not product code: the security test names its hostile payloads.
  'frontend/src/security/renderAsText.test.tsx': 'el.innerHTML = "<img src=x onerror=1>"; fetch("/api/x");',
  'frontend/src/test/stubFetch.ts': 'export const f = () => fetch("/api/x");',
};

test('each rule fires on every script type the bundle can contain, and leaves tests alone', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'code-protocol-scan-'));
  try {
    for (const [rel, text] of Object.entries(FIXTURE)) {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), text);
    }
    assert.deepEqual(scan(root).out.sort(), [
      'frontend/index.html: a style by any route (attribute, <style>, a style key, .style access)',
      'frontend/public/boot.js: raw-HTML, eval, history or cross-frame sink',
      'frontend/public/inject.css: a style-injecting, markdown or HTML-rendering import',
      'frontend/public/page.html: a style by any route (attribute, <style>, a style key, .style access)',
      'frontend/src/Card.tsx: fetch call',
      'frontend/src/Live.ts: EventSource',
      'frontend/src/Md.tsx: a style-injecting, markdown or HTML-rendering import',
      'frontend/src/Spread.tsx: JSX spread props',
      'frontend/src/Styled.jsx: a style by any route (attribute, <style>, a style key, .style access)',
      'frontend/src/Styled.jsx: element built or URL set outside JSX',
      'frontend/src/Toast.tsx: a style-injecting, markdown or HTML-rendering import',
      'frontend/src/View.jsx: an <a> element',
      'frontend/src/View.jsx: expression-built link, source or form target',
      'frontend/src/lib/cookie.cts: raw-HTML, eval, history or cross-frame sink',
      'frontend/src/lib/hist.ts: raw-HTML, eval, history or cross-frame sink',
      'frontend/src/lib/legacy.cjs: raw-HTML, eval, history or cross-frame sink',
      'frontend/src/lib/nav.mts: raw-HTML, eval, history or cross-frame sink',
      'frontend/src/lib/paint.js: a style by any route (attribute, <style>, a style key, .style access)',
      'frontend/src/lib/x.js: raw-HTML, eval, history or cross-frame sink',
      'frontend/src/lib/y.mjs: root-relative /api literal',
    ].sort());
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
