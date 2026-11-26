import { CodedError } from './errors.js';

// Who is acting. cc forwards every MCP call with caller {sessionId, project}; a
// session whose project is `.conduct` is a conductor (cc's own rule), any other
// session a worker, and a null sessionId an anonymous caller. Every HTTP route
// acts as HUMAN; transitions the plugin derives itself are by PLUGIN.
export const CONDUCTOR_PROJECT = '.conduct';
export const HUMAN = Object.freeze({ kind: 'human', sessionId: null });
export const PLUGIN = Object.freeze({ kind: 'plugin', sessionId: null });
const ANONYMOUS = Object.freeze({ kind: 'anonymous', sessionId: null });

export const isConductorProject = (project) => project === CONDUCTOR_PROJECT;

export function actorFromCaller(caller) {
  const sessionId = caller?.sessionId;
  if (typeof sessionId !== 'string' || sessionId === '') return ANONYMOUS;
  return { kind: isConductorProject(caller.project) ? 'conductor' : 'worker', sessionId };
}

// The stored form of an actor (no frozen prototype quirks, only the two fields).
export const actorRecord = (actor) => ({ kind: actor.kind, sessionId: actor.sessionId ?? null });

export function requireSession(actor) {
  if (actor.kind === 'anonymous') {
    throw new CodedError('CALLER_ANONYMOUS', 'this tool changes state and needs a calling session; anonymous callers may only read');
  }
}

export function requireConductor(actor) {
  if (actor.kind !== 'conductor') throw new CodedError('NOT_CONDUCTOR', 'only a conductor session may do this');
}

// `root` is the root run of the tree: assignment lives there.
export const isAssigned = (root, actor) => actor.kind === 'conductor' && root.conductorSessionId === actor.sessionId;
