import fs from 'node:fs';
import path from 'node:path';
import { PROTOCOL_ID_RE, RUN_ID_RE } from './ids.js';
import { migrateProtocol, migrateRun } from './migrate.js';
import { appendTrail, dropOutputTails } from './trail.js';

// File store under the plugin data dir:
//   <dataDir>/protocols/<p-id>.json   one protocol definition each
//   <dataDir>/runs/<r-id>.json        one run each
//   <dataDir>/outbox.json             queued conductor messages
// Every record is loaded into memory at start; each write replaces one file
// atomically (tmp + rename). Callers serialize writes (engine/notifier lock).

export function atomicWrite(file, content) {
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  try {
    fs.writeFileSync(tmp, content, { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* the original error is the one to report */ }
    throw e;
  }
}

export function createStore({ dataDir, now = Date.now }) {
  if (typeof dataDir !== 'string' || !path.isAbsolute(dataDir)) {
    throw new Error('code-protocol store needs an absolute data dir (CONDUCTOR_PLUGIN_DATA_DIR)');
  }
  const protocolsDir = path.join(dataDir, 'protocols');
  const runsDir = path.join(dataDir, 'runs');
  const outboxFile = path.join(dataDir, 'outbox.json');
  const protocols = new Map();
  const runs = new Map();
  let outbox = { messages: [] };

  // A record file name is built only from an id that passed its regex.
  const recordFile = (dir, re, id) => {
    if (typeof id !== 'string' || !re.test(id)) throw new Error(`unsafe record id: ${JSON.stringify(id)}`);
    return path.join(dir, `${id}.json`);
  };
  const readJson = (file) => {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (e) { throw new Error(`code-protocol: cannot load ${file}: ${e.message}`); }
  };
  const loadDir = (dir, re, into) => {
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith('.json')) continue;
      const id = name.slice(0, -'.json'.length);
      if (!re.test(id)) continue;
      const rec = readJson(path.join(dir, name));
      if (rec?.id !== id) throw new Error(`code-protocol: cannot load ${path.join(dir, name)}: its id does not match the file name`);
      into.set(id, rec);
    }
  };

  // A check still "running" when the process stopped can never finish: it becomes
  // a failed attempt with code INTERRUPTED. Idempotent — a recovered run has no
  // running check left.
  function recoverInterruptedChecks() {
    const at = new Date(now()).toISOString();
    for (const run of runs.values()) {
      let touched = false;
      for (const st of Object.values(run.steps)) {
        if (st.check?.status !== 'running') continue;
        dropOutputTails(st);
        st.check = { ...st.check, status: 'failed', code: 'INTERRUPTED', error: 'the plugin stopped while the command ran', finishedAt: at };
        appendTrail(st, { at, actor: { kind: 'plugin', sessionId: null }, event: 'check-finished', check: st.check });
        touched = true;
      }
      if (touched) putRun(run);
    }
  }

  // Upgrades stored records in place and rewrites only those that changed.
  function migrateRecords() {
    for (const p of protocols.values()) if (migrateProtocol(p)) atomicWrite(recordFile(protocolsDir, PROTOCOL_ID_RE, p.id), `${JSON.stringify(p, null, 2)}\n`);
    for (const r of runs.values()) if (migrateRun(r)) putRun(r);
  }

  function putRun(run) {
    atomicWrite(recordFile(runsDir, RUN_ID_RE, run.id), `${JSON.stringify(run, null, 2)}\n`);
    runs.set(run.id, run);
  }

  return {
    dataDir,
    load() {
      for (const dir of [dataDir, protocolsDir, runsDir]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      loadDir(protocolsDir, PROTOCOL_ID_RE, protocols);
      loadDir(runsDir, RUN_ID_RE, runs);
      if (fs.existsSync(outboxFile)) {
        outbox = readJson(outboxFile);
        if (!Array.isArray(outbox?.messages)) throw new Error(`code-protocol: cannot load ${outboxFile}: no messages array`);
      }
      migrateRecords();
      recoverInterruptedChecks();
    },
    // Reads return the live in-memory record: callers clone before mutating.
    protocols: () => protocols,
    getProtocol: (id) => (typeof id === 'string' && PROTOCOL_ID_RE.test(id) ? protocols.get(id) ?? null : null),
    putProtocol(p) {
      atomicWrite(recordFile(protocolsDir, PROTOCOL_ID_RE, p.id), `${JSON.stringify(p, null, 2)}\n`);
      protocols.set(p.id, p);
    },
    deleteProtocol(id) {
      fs.rmSync(recordFile(protocolsDir, PROTOCOL_ID_RE, id), { force: true });
      protocols.delete(id);
    },
    runs: () => runs,
    getRun: (id) => (typeof id === 'string' && RUN_ID_RE.test(id) ? runs.get(id) ?? null : null),
    putRun,
    deleteRun(id) {
      fs.rmSync(recordFile(runsDir, RUN_ID_RE, id), { force: true });
      runs.delete(id);
    },
    outbox: () => outbox.messages,
    putOutbox(messages) {
      atomicWrite(outboxFile, `${JSON.stringify({ messages }, null, 2)}\n`);
      outbox = { messages };
    },
  };
}
