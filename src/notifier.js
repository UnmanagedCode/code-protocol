import { newMessageId } from './ids.js';
import { NOTIFY_MAX_ATTEMPTS, NOTIFY_RETRY_MS, NOTIFY_UNASSIGNED_TTL_MS } from './limits.js';
import { withLock } from './mutex.js';
import { appendTrail } from './trail.js';

// Persisted outbox of messages to a run tree's assigned conductor, delivered
// through cc's send_prompt. The target is resolved at send time, so a message
// queued while a run has no conductor goes to whoever claims it. A busy conductor
// receives it as a mid-turn steer.
//
// At most one message per run is pending: a newer one replaces it, counts it in
// `folded` and inherits its retry state (attempts, lastError, nextAttemptAt), so
// a run that keeps producing updates while sends fail still reaches
// NOTIFY_MAX_ATTEMPTS. A message being sent is never replaced: an update during
// the send queues a separate message, and if the send fails the in-flight
// message is folded into it. A message that waits NOTIFY_UNASSIGNED_TTL_MS for a
// conductor is dropped like an undeliverable one.
//
// Message: {id, runId, stepId, text, folded, createdAt, attempts, lastError, nextAttemptAt}.
export function createNotifier({ store, cc, now = Date.now, schedule = defaultSchedule, emit = () => {}, log = console }) {
  const lock = (fn) => withLock(store.dataDir, fn);
  let flushing = null;
  let again = false;
  let armedFor = Infinity; // due time (now() ms) of the earliest armed timer
  let inFlightId = null; // id of the message whose send is in progress

  const rootOf = (run) => {
    let r = run;
    while (r?.parent) r = store.getRun(r.parent.runId);
    return r;
  };
  const targetOf = (runId) => rootOf(store.getRun(runId))?.conductorSessionId ?? null;

  // Called inside the caller's store lock.
  function enqueue(runId, stepId, text) {
    const pending = store.outbox().find((m) => m.runId === runId && m.id !== inFlightId);
    const msg = {
      id: newMessageId(), runId, stepId, text, folded: pending ? pending.folded + 1 : 0, createdAt: new Date(now()).toISOString(),
      attempts: pending?.attempts ?? 0, lastError: pending?.lastError ?? null, nextAttemptAt: pending?.nextAttemptAt ?? 0,
    };
    store.putOutbox([...store.outbox().filter((m) => m.id !== pending?.id), msg]);
  }

  const wireText = (m) => (m.folded > 0
    ? `${m.text} (${m.folded} earlier code-protocol update${m.folded === 1 ? '' : 's'} on this run ${m.folded === 1 ? 'was' : 'were'} folded into this message.)`
    : m.text);

  // Called inside the caller's store lock: drops every message of these runs.
  function dropRuns(runIds) {
    const ids = new Set(runIds);
    const kept = store.outbox().filter((m) => !ids.has(m.runId));
    if (kept.length !== store.outbox().length) store.putOutbox(kept);
  }

  function arm(ms) {
    const due = now() + ms;
    if (due >= armedFor) return;
    armedFor = due;
    schedule(() => { if (armedFor === due) armedFor = Infinity; kick(); }, ms);
  }

  async function flushOnce() {
    for (const msg of [...store.outbox()]) {
      if (!store.outbox().some((m) => m.id === msg.id)) continue;
      if (!store.getRun(msg.runId)) {
        await lock(() => store.putOutbox(store.outbox().filter((m) => m.id !== msg.id)));
        continue;
      }
      const target = targetOf(msg.runId);
      if (!target) {
        // Waits for an assignment, consuming no attempt, until it expires.
        const left = Date.parse(msg.createdAt) + NOTIFY_UNASSIGNED_TTL_MS - now();
        if (left > 0) { arm(left); continue; }
        await lock(() => {
          if (!store.outbox().some((m) => m.id === msg.id)) return;
          store.putOutbox(store.outbox().filter((m) => m.id !== msg.id));
          recordDrop(msg, msg.attempts, `no conductor was assigned within ${NOTIFY_UNASSIGNED_TTL_MS} ms`);
        });
        continue;
      }
      const wait = msg.nextAttemptAt - now();
      if (wait > 0) { arm(wait); continue; }
      inFlightId = msg.id;
      let res;
      try { res = await cc.sendPrompt(target, wireText(msg)); } finally { inFlightId = null; }
      await lock(() => {
        const current = store.outbox().find((m) => m.id === msg.id);
        if (!current) return;
        const others = store.outbox().filter((m) => m.id !== msg.id);
        if (res.delivered) {
          store.putOutbox(others);
          return;
        }
        const lastError = `${res.code}${res.reason ? `: ${res.reason}` : ''}`;
        const attempts = current.attempts + 1;
        // A newer message for the run arrived during the send: it absorbs this one.
        const newer = others.find((m) => m.runId === msg.runId);
        const kept = newer
          ? { ...newer, folded: newer.folded + current.folded + 1, attempts: Math.max(attempts, newer.attempts), lastError, nextAttemptAt: now() + NOTIFY_RETRY_MS }
          : { ...current, attempts, lastError, nextAttemptAt: now() + NOTIFY_RETRY_MS };
        const rest = others.filter((m) => m.id !== kept.id);
        if (kept.attempts >= NOTIFY_MAX_ATTEMPTS) {
          store.putOutbox(rest);
          recordDrop(kept, kept.attempts, lastError);
          log.warn(`code-protocol: dropped message ${kept.id} for run ${kept.runId} after ${kept.attempts} attempts: ${lastError}`);
          return;
        }
        store.putOutbox([...rest, kept]);
        arm(NOTIFY_RETRY_MS);
      });
    }
  }

  // The give-up is visible in the tracker as a notify-failed trail entry.
  function recordDrop(msg, attempts, lastError) {
    const run = store.getRun(msg.runId);
    if (!run || !msg.stepId || !run.steps[msg.stepId]) return;
    const copy = structuredClone(run);
    appendTrail(copy.steps[msg.stepId], {
      at: new Date(now()).toISOString(), actor: { kind: 'plugin', sessionId: null }, event: 'notify-failed',
      text: wireText(msg), attempts, lastError,
    });
    store.putRun(copy);
    emit({ type: 'run', id: run.id });
  }

  // Starts a delivery pass (or queues one behind the running pass). Resolves when
  // the outbox has been walked; deliveries never overlap.
  function kick() {
    if (flushing) { again = true; return flushing; }
    flushing = (async () => {
      try {
        do {
          again = false;
          await flushOnce();
        } while (again);
      } catch (e) {
        log.error('code-protocol: message delivery failed', e);
      } finally {
        flushing = null;
      }
    })();
    return flushing;
  }

  return {
    enqueue,
    dropRuns,
    kick,
    start: kick,
    // Resolves once no delivery pass is running (tests).
    idle: () => flushing ?? Promise.resolve(),
  };
}

function defaultSchedule(fn, ms) {
  const t = setTimeout(fn, ms);
  t.unref?.();
}
