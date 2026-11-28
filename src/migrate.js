// One-shot, idempotent upgrades of stored records, run by store.load before
// anything reads them. Each only adds fields, and returns whether it changed the
// record (the store writes only changed records).

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// Total over malformed records: anything that is not the expected shape is skipped, never thrown on.
function fillSubprotocolParams(phases) {
  if (!Array.isArray(phases)) return false;
  let changed = false;
  for (const ph of phases) {
    if (!isObj(ph) || !Array.isArray(ph.steps)) continue;
    for (const s of ph.steps) {
      if (isObj(s) && s.type === 'subprotocol' && !isObj(s.params)) { s.params = {}; changed = true; }
    }
  }
  return changed;
}

// Run parameters: protocols declare `params` and sub-protocol steps map them.
export function migrateProtocol(p) {
  let changed = false;
  if (!Array.isArray(p.params)) { p.params = []; changed = true; }
  if (fillSubprotocolParams(p.phases)) changed = true;
  return changed;
}

// Runs hold `params` values; their snapshots carry declarations and mappings.
export function migrateRun(r) {
  let changed = false;
  if (!isObj(r.params)) { r.params = {}; changed = true; }
  for (const d of isObj(r.definitions) ? Object.values(r.definitions) : []) {
    if (!isObj(d)) continue;
    if (!Array.isArray(d.params)) { d.params = []; changed = true; }
    if (fillSubprotocolParams(d.phases)) changed = true;
  }
  if (fillSubprotocolParams(isObj(r.definition) ? r.definition.phases : undefined)) changed = true;
  return changed;
}
