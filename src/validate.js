import { CodedError } from './errors.js';
import { SLUG_RE } from './ids.js';
import * as L from './limits.js';

export const STEP_TYPES = Object.freeze(['freeform', 'checklist', 'human', 'command', 'quorum', 'subprotocol']);
// The field each type requires; refused on every other type.
const TYPE_FIELD = Object.freeze({ checklist: 'items', command: 'command', quorum: 'quorum', subprotocol: 'protocolId' });
const ARTIFACT_TYPES = new Set(['freeform', 'checklist', 'quorum', 'human']);
const STEP_KEYS = new Set(['id', 'title', 'dod', 'type', 'dependsOn', 'artifactsRequired', ...Object.values(TYPE_FIELD)]);
const PHASE_KEYS = new Set(['id', 'title', 'description', 'steps']);
const COMMAND_KEYS = new Set(['shell', 'project', 'worktree', 'timeoutMs']);
const QUORUM_KEYS = new Set(['required', 'of']);
const ITEM_KEYS = new Set(['id', 'text']);

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isInt = (v) => Number.isInteger(v);

// The protocol ids `def` names in subprotocol steps.
export function subprotocolRefs(phases) {
  const refs = new Set();
  for (const ph of phases) for (const s of ph.steps) if (s.type === 'subprotocol') refs.add(s.protocolId);
  return refs;
}

// Validates a protocol body {name, description?, phases} and returns its
// normalized form. `protocols` is the store's id → protocol map; `selfId` the id
// being updated (null on create), whose stored phases the candidate replaces when
// looking for sub-protocol cycles. Throws DEFINITION_INVALID with every error.
export function validateProtocol(body, { protocols, selfId = null }) {
  const errors = [];
  const err = (path, code, message) => errors.push({ path, code, message });
  const text = (v, path, { max, required }) => {
    if (v === undefined || v === null) {
      if (required) err(path, 'FIELD_INVALID', 'is required');
      return '';
    }
    if (typeof v !== 'string') { err(path, 'FIELD_INVALID', 'must be a string'); return ''; }
    if (required && v.trim() === '') err(path, 'FIELD_INVALID', 'must not be empty');
    if (v.length > max) err(path, 'FIELD_INVALID', `must be at most ${max} characters`);
    return v;
  };
  const unknownKeys = (obj, allowed, path) => {
    for (const k of Object.keys(obj)) if (!allowed.has(k)) err(`${path}.${k}`, 'FIELD_INVALID', 'is not a known field');
  };
  const slug = (v, path) => {
    if (typeof v !== 'string' || !SLUG_RE.test(v)) { err(path, 'FIELD_INVALID', `must match ${SLUG_RE}`); return null; }
    return v;
  };

  if (!isObj(body)) throw new CodedError('DEFINITION_INVALID', 'a protocol definition must be an object', { errors: [{ path: '', code: 'FIELD_INVALID', message: 'must be an object' }] });
  const name = text(body.name, 'name', { max: L.TITLE_MAX_CHARS, required: true });
  const description = text(body.description, 'description', { max: L.TEXT_MAX_CHARS, required: false });

  const phases = [];
  if (!Array.isArray(body.phases) || body.phases.length === 0) {
    err('phases', 'FIELD_INVALID', 'must be a non-empty array');
  } else if (body.phases.length > L.PHASES_MAX) {
    err('phases', 'FIELD_INVALID', `must have at most ${L.PHASES_MAX} phases`);
  } else {
    const phaseIds = new Set();
    const stepPhase = new Map(); // stepId → phase index
    body.phases.forEach((ph, pi) => {
      const pp = `phases[${pi}]`;
      if (!isObj(ph)) { err(pp, 'FIELD_INVALID', 'must be an object'); return; }
      unknownKeys(ph, PHASE_KEYS, pp);
      const id = slug(ph.id, `${pp}.id`);
      if (id !== null) {
        if (phaseIds.has(id)) err(`${pp}.id`, 'DUPLICATE_ID', `phase id '${id}' is used twice`);
        phaseIds.add(id);
      }
      const phase = {
        id,
        title: text(ph.title, `${pp}.title`, { max: L.TITLE_MAX_CHARS, required: true }),
        description: text(ph.description, `${pp}.description`, { max: L.TEXT_MAX_CHARS, required: false }),
        steps: [],
      };
      phases.push(phase);
      if (!Array.isArray(ph.steps) || ph.steps.length === 0) { err(`${pp}.steps`, 'FIELD_INVALID', 'must be a non-empty array'); return; }
      if (ph.steps.length > L.STEPS_PER_PHASE_MAX) { err(`${pp}.steps`, 'FIELD_INVALID', `must have at most ${L.STEPS_PER_PHASE_MAX} steps`); return; }
      ph.steps.forEach((s, si) => {
        const sp = `${pp}.steps[${si}]`;
        if (!isObj(s)) { err(sp, 'FIELD_INVALID', 'must be an object'); return; }
        unknownKeys(s, STEP_KEYS, sp);
        const step = validateStep(s, sp, { text, slug, err, protocols, selfId });
        if (step.id !== null) {
          if (stepPhase.has(step.id)) err(`${sp}.id`, 'DUPLICATE_ID', `step id '${step.id}' is used twice in this protocol`);
          else stepPhase.set(step.id, pi);
        }
        phase.steps.push(step);
      });
    });
    checkDependencies(phases, stepPhase, err);
  }
  if (errors.length === 0) checkSubprotocolCycles(phases, { protocols, selfId, err });
  if (errors.length > 0) {
    throw new CodedError('DEFINITION_INVALID', `the protocol definition is invalid: ${errors[0].path} ${errors[0].message}${errors.length > 1 ? ` (+${errors.length - 1} more)` : ''}`, { errors });
  }
  return { name, description, phases };
}

function validateStep(s, sp, { text, slug, err, protocols, selfId }) {
  const type = STEP_TYPES.includes(s.type) ? s.type : null;
  if (type === null) err(`${sp}.type`, 'FIELD_INVALID', `must be one of ${STEP_TYPES.join(', ')}`);
  const step = {
    id: slug(s.id, `${sp}.id`),
    title: text(s.title, `${sp}.title`, { max: L.TITLE_MAX_CHARS, required: true }),
    dod: text(s.dod, `${sp}.dod`, { max: L.TEXT_MAX_CHARS, required: false }),
    type,
    dependsOn: [],
    artifactsRequired: false,
  };
  if (s.dependsOn !== undefined) {
    if (!Array.isArray(s.dependsOn) || s.dependsOn.some((d) => typeof d !== 'string')) err(`${sp}.dependsOn`, 'FIELD_INVALID', 'must be an array of step ids');
    else step.dependsOn = [...new Set(s.dependsOn)];
  }
  if (s.artifactsRequired !== undefined) {
    if (typeof s.artifactsRequired !== 'boolean') err(`${sp}.artifactsRequired`, 'FIELD_INVALID', 'must be a boolean');
    else if (s.artifactsRequired && type !== null && !ARTIFACT_TYPES.has(type)) {
      err(`${sp}.artifactsRequired`, 'TYPE_FIELD_MISMATCH', `a ${type} step takes no artifacts`);
    } else step.artifactsRequired = s.artifactsRequired;
  }
  for (const [t, field] of Object.entries(TYPE_FIELD)) {
    const present = s[field] !== undefined;
    if (type === t && !present) err(`${sp}.${field}`, 'FIELD_INVALID', `is required for a ${t} step`);
    if (type !== null && type !== t && present) err(`${sp}.${field}`, 'TYPE_FIELD_MISMATCH', `belongs to ${t} steps, not ${type}`);
  }
  if (type === 'checklist' && s.items !== undefined) step.items = validateItems(s.items, `${sp}.items`, { text, slug, err });
  if (type === 'command' && s.command !== undefined) step.command = validateCommand(s.command, `${sp}.command`, { text, err });
  if (type === 'quorum' && s.quorum !== undefined) step.quorum = validateQuorum(s.quorum, `${sp}.quorum`, err);
  if (type === 'subprotocol' && s.protocolId !== undefined) {
    if (typeof s.protocolId !== 'string') err(`${sp}.protocolId`, 'FIELD_INVALID', 'must be a protocol id');
    else {
      if (s.protocolId !== selfId && !protocols.has(s.protocolId)) err(`${sp}.protocolId`, 'SUBPROTOCOL_UNKNOWN', `no protocol '${s.protocolId}'`);
      step.protocolId = s.protocolId;
    }
  }
  return step;
}

function validateItems(items, path, { text, slug, err }) {
  if (!Array.isArray(items) || items.length === 0 || items.length > L.ITEMS_MAX) {
    err(path, 'FIELD_INVALID', `must be an array of 1..${L.ITEMS_MAX} items`);
    return [];
  }
  const ids = new Set();
  return items.map((it, i) => {
    const ip = `${path}[${i}]`;
    if (!isObj(it)) { err(ip, 'FIELD_INVALID', 'must be an object'); return { id: null, text: '' }; }
    for (const k of Object.keys(it)) if (!ITEM_KEYS.has(k)) err(`${ip}.${k}`, 'FIELD_INVALID', 'is not a known field');
    const id = slug(it.id, `${ip}.id`);
    if (id !== null) {
      if (ids.has(id)) err(`${ip}.id`, 'DUPLICATE_ID', `item id '${id}' is used twice in this step`);
      ids.add(id);
    }
    return { id, text: text(it.text, `${ip}.text`, { max: L.TEXT_MAX_CHARS, required: true }) };
  });
}

function validateCommand(c, path, { text, err }) {
  const out = { shell: '', project: null, worktree: null, timeoutMs: null };
  if (!isObj(c)) { err(path, 'FIELD_INVALID', 'must be an object'); return out; }
  for (const k of Object.keys(c)) if (!COMMAND_KEYS.has(k)) err(`${path}.${k}`, 'FIELD_INVALID', 'is not a known field');
  out.shell = text(c.shell, `${path}.shell`, { max: L.COMMAND_SHELL_MAX_CHARS, required: true });
  if (out.shell.includes('\0')) err(`${path}.shell`, 'FIELD_INVALID', 'must not contain NUL');
  for (const k of ['project', 'worktree']) {
    if (c[k] === undefined || c[k] === null) continue;
    if (typeof c[k] !== 'string' || c[k].trim() === '' || c[k].length > L.TITLE_MAX_CHARS) err(`${path}.${k}`, 'FIELD_INVALID', 'must be a non-empty name');
    else out[k] = c[k];
  }
  if (c.timeoutMs !== undefined && c.timeoutMs !== null) {
    if (!isInt(c.timeoutMs) || c.timeoutMs < L.COMMAND_MIN_TIMEOUT_MS || c.timeoutMs > L.COMMAND_MAX_TIMEOUT_MS) {
      err(`${path}.timeoutMs`, 'FIELD_INVALID', `must be an integer from ${L.COMMAND_MIN_TIMEOUT_MS} to ${L.COMMAND_MAX_TIMEOUT_MS}`);
    } else out.timeoutMs = c.timeoutMs;
  }
  return out;
}

function validateQuorum(q, path, err) {
  if (!isObj(q)) { err(path, 'FIELD_INVALID', 'must be an object'); return { required: 1, of: 1 }; }
  for (const k of Object.keys(q)) if (!QUORUM_KEYS.has(k)) err(`${path}.${k}`, 'FIELD_INVALID', 'is not a known field');
  const { required, of } = q;
  if (!isInt(required) || !isInt(of) || required < 1 || required > of || of > L.QUORUM_MAX) {
    err(path, 'FIELD_INVALID', `needs integers 1 <= required <= of <= ${L.QUORUM_MAX}`);
  }
  return { required, of };
}

function checkDependencies(phases, stepPhase, err) {
  phases.forEach((ph, pi) => ph.steps.forEach((s, si) => {
    for (const d of s.dependsOn) {
      const path = `phases[${pi}].steps[${si}].dependsOn`;
      if (d === s.id) err(path, 'DEPENDENCY_SELF', `step '${s.id}' depends on itself`);
      else if (!stepPhase.has(d)) err(path, 'DEPENDENCY_UNKNOWN', `step '${s.id}' depends on unknown step '${d}'`);
      else if (stepPhase.get(d) !== pi) err(path, 'DEPENDENCY_CROSS_PHASE', `step '${s.id}' depends on '${d}' in another phase; dependencies stay inside one phase`);
    }
  }));
  // Cycle search per phase (depth-first, white/grey/black).
  phases.forEach((ph, pi) => {
    const deps = new Map(ph.steps.filter((s) => s.id !== null).map((s) => [s.id, s.dependsOn.filter((d) => d !== s.id && stepPhase.get(d) === pi)]));
    const state = new Map();
    const stack = [];
    const reported = new Set();
    const visit = (id) => {
      state.set(id, 'grey');
      stack.push(id);
      for (const d of deps.get(id) ?? []) {
        if (state.get(d) === 'grey') {
          const cycle = [...stack.slice(stack.indexOf(d)), d];
          const key = [...cycle].slice(0, -1).sort().join(',');
          if (!reported.has(key)) {
            reported.add(key);
            err(`phases[${pi}].steps`, 'DEPENDENCY_CYCLE', `dependency cycle: ${cycle.join(' -> ')}`);
          }
        } else if (!state.has(d)) visit(d);
      }
      stack.pop();
      state.set(id, 'black');
    };
    for (const id of deps.keys()) if (!state.has(id)) visit(id);
  });
}

// A protocol must never reach itself through sub-protocol steps.
function checkSubprotocolCycles(phases, { protocols, selfId, err }) {
  const SELF = selfId ?? '(this protocol)';
  const refsOf = (id) => (id === SELF ? subprotocolRefs(phases) : protocols.has(id) ? subprotocolRefs(protocols.get(id).phases) : new Set());
  const path = [SELF];
  const seen = new Set();
  const walk = (id) => {
    for (const r of refsOf(id)) {
      if (r === SELF) {
        err('phases', 'SUBPROTOCOL_CYCLE', `sub-protocol cycle: ${[...path, r].join(' -> ')}`);
        return true;
      }
      if (seen.has(r)) continue;
      seen.add(r);
      path.push(r);
      if (walk(r)) return true;
      path.pop();
    }
    return false;
  };
  walk(SELF);
}
