import { CodedError } from './errors.js';
import { SLUG_RE } from './ids.js';
import * as L from './limits.js';

// Run parameters: declaration rules, value checks, {{id}} placeholders and the
// environment variables command checks receive. Shared by the validator, the
// engine and the views.

// {{<slug>}} and nothing else; derived from SLUG_RE so the two stay one source.
const SLUG_BODY = SLUG_RE.source.replace(/^\^/, '').replace(/\$$/, '');
const placeholderRe = () => new RegExp(`\\{\\{(${SLUG_BODY})\\}\\}`, 'g');

// A param id as the environment variable a command check reads. Slugs are
// lowercase with no `_`, so the mapping is injective, and the result always
// matches cc's env name rule.
export const ENV_PREFIX = 'CP_PARAM_';
export const envName = (id) => `${ENV_PREFIX}${id.toUpperCase().replaceAll('-', '_')}`;

export const paramEnv = (params) => Object.fromEntries(Object.entries(params).map(([id, v]) => [envName(id), v]));

// Compiles `pattern` on its own (throws SyntaxError) and returns the RegExp that
// must match a whole value. Compiling it alone refuses input like `a)|(b` that
// would otherwise escape the wrapper.
export function compilePattern(pattern) {
  new RegExp(pattern, 'u');
  return new RegExp(`^(?:${pattern})$`, 'u');
}

export const placeholdersIn = (text) => [...String(text).matchAll(placeholderRe())].map((m) => m[1]);

// Single pass: a value is never re-expanded. A placeholder without a value stays raw.
export const substitute = (text, params) => text.replace(placeholderRe(), (m, id) => (Object.hasOwn(params, id) ? params[id] : m));

// The text fields that may carry placeholders. `fn(text, relPath)` is applied to
// each; the result is a copy of the step / phase with the returned texts.
export function mapPhaseTemplates(phase, fn) {
  return { ...phase, title: fn(phase.title, 'title') };
}
export function mapStepTemplates(step, fn) {
  const out = { ...step, title: fn(step.title, 'title'), dod: fn(step.dod, 'dod') };
  if (step.items) out.items = step.items.map((it, i) => ({ ...it, text: fn(it.text, `items[${i}].text`) }));
  if (step.decision) {
    out.decision = {
      ...step.decision,
      question: fn(step.decision.question, 'decision.question'),
      options: step.decision.options.map((o, i) => ({ ...o, label: fn(o.label, `decision.options[${i}].label`) })),
    };
  }
  return out;
}

const invalid = (message, details) => new CodedError('INVALID_ARGUMENT', message, details);

// Validates supplied values against declarations; returns {id: value} in
// declaration order or throws INVALID_ARGUMENT {param, reason[, pattern]}.
export function checkParams(decls, supplied) {
  if (supplied === undefined || supplied === null) supplied = {};
  if (typeof supplied !== 'object' || Array.isArray(supplied)) throw invalid('params must be an object of strings', { reason: 'invalid' });
  const declared = new Set(decls.map((d) => d.id));
  for (const k of Object.keys(supplied)) {
    if (!declared.has(k)) throw invalid(`param '${k}' is not declared by the protocol`, { param: k, reason: 'undeclared' });
  }
  const out = {};
  for (const d of decls) {
    if (!Object.hasOwn(supplied, d.id)) throw invalid(`param '${d.id}' (${d.label}) is required`, { param: d.id, reason: 'missing' });
    const v = supplied[d.id];
    if (typeof v !== 'string' || v.length > L.PARAM_VALUE_MAX_CHARS || v.includes('\0')) {
      throw invalid(`param '${d.id}' must be a string of at most ${L.PARAM_VALUE_MAX_CHARS} characters without NUL`, { param: d.id, reason: 'invalid' });
    }
    if (!compilePattern(d.pattern).test(v)) throw invalid(`param '${d.id}' does not match its pattern ${d.pattern}`, { param: d.id, reason: 'mismatch', pattern: d.pattern });
    out[d.id] = v;
  }
  return out;
}

// A sub-protocol step's mapping with {{parentId}} placeholders resolved.
export const resolveChildParams = (mapping, parentParams) => Object.fromEntries(Object.entries(mapping).map(([k, v]) => [k, substitute(v, parentParams)]));

const withVia = (e, via) => (e instanceof CodedError ? new CodedError(e.code, `sub-protocol step '${via.at(-1)}': ${e.message}`, { ...e.details, via }) : e);

// Checks, for the run `protocolId` with `params`, every descendant run's params
// (conditional steps included). `definitions` is a run's snapshot map. Refuses
// with details.via = the sub-protocol step ids from the root. The sub-protocol
// graph is acyclic, so the walk ends; equal (protocol, params) pairs are walked once.
export function checkParamTree(definitions, protocolId, params, via = [], seen = new Set()) {
  const key = `${protocolId}\0${JSON.stringify(params)}`;
  if (seen.has(key)) return;
  seen.add(key);
  for (const ph of definitions[protocolId].phases) {
    for (const s of ph.steps) {
      if (s.type !== 'subprotocol') continue;
      const chain = [...via, s.id];
      let childParams;
      try {
        childParams = checkParams(definitions[s.protocolId].params, resolveChildParams(s.params, params));
      } catch (e) {
        throw withVia(e, chain);
      }
      checkParamTree(definitions, s.protocolId, childParams, chain, seen);
    }
  }
}
