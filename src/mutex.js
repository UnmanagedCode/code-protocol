// Minimal per-key async mutex: a promise chain per key serializes the callbacks
// so mutations sharing a key never interleave. The engine and the notifier key
// every store mutation by the store's data dir, so one store has one write path.
const tails = new Map();

export function withLock(key, fn) {
  const prev = tails.get(key) ?? Promise.resolve();
  // Run fn after the previous holder settles, regardless of its outcome.
  const result = prev.then(fn, fn);
  // Keep the chain alive but swallow errors in the stored tail so one failed
  // critical section never rejects the next caller's wait.
  tails.set(key, result.then(() => {}, () => {}));
  return result;
}
