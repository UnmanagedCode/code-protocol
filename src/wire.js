import { EventEmitter } from 'node:events';
import { createEngine } from './engine.js';
import { createNotifier } from './notifier.js';
import { SSE_MAX_CLIENTS } from './limits.js';
import { createStore } from './store.js';

// Builds the plugin's state: store (loaded), notifier and engine sharing one
// change-event emitter. server.js and the tests both wire through here.
export function buildApp({ dataDir, cc, now = Date.now, schedule, checkWaitMs, log = console }) {
  const store = createStore({ dataDir, now });
  store.load();
  const events = new EventEmitter();
  // One listener per SSE stream, plus headroom for the process's own.
  events.setMaxListeners(SSE_MAX_CLIENTS + 8);
  const notifier = createNotifier({ store, cc, now, schedule, log, emit: (ev) => events.emit('change', ev) });
  const engine = createEngine({ store, cc, notifier, events, now, checkWaitMs });
  return { store, events, notifier, engine };
}

export function dataDirFromEnv(env) {
  const dir = env.CONDUCTOR_PLUGIN_DATA_DIR;
  if (!dir) throw new Error('CONDUCTOR_PLUGIN_DATA_DIR is not set: code-protocol runs as a code-conductor plugin');
  return dir;
}
