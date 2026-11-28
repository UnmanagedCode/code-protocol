import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHECK_WAIT_MS } from '../src/limits.js';
import { checkSchema } from './_jsonSchemaSubset.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(path.join(ROOT, 'conductor.plugin.json'), 'utf8'));
const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

// cc's tool inputSchema subset (checkSchemaSubset, cc src/plugins/manifest.ts).
const ROOT_KEYS = new Set(['type', 'properties', 'required', 'description', 'additionalProperties']);
const PROP_KEYS = new Set(['type', 'description', 'enum', 'minLength', 'maxLength', 'pattern', 'minimum', 'maximum', 'items', 'default']);
const ITEM_KEYS = new Set(['type', 'description']);
const AUDIENCES = new Set(['all', 'conductor', 'worker']);
const MCP_TIMEOUT_CAP = 120000;

test('the manifest identity is code-protocol, named "Code Protocol" in name and navLabel, at the package version', () => {
  assert.equal(manifest.id, 'code-protocol');
  assert.equal(manifest.name, 'Code Protocol');
  assert.equal(manifest.frontend.navLabel, 'Code Protocol');
  assert.equal(manifest.pluginApi, 1);
  assert.equal(manifest.version, pkg.version);
  assert.deepEqual(Object.keys(pkg.dependencies), ['express']);
});

test("every tool inputSchema is inside cc's flat subset", () => {
  for (const tool of manifest.mcp.tools) {
    const s = tool.inputSchema;
    assert.equal(s.type, 'object', `${tool.name} root type`);
    for (const k of Object.keys(s)) assert.ok(ROOT_KEYS.has(k), `${tool.name} root key ${k}`);
    assert.equal(typeof s.additionalProperties, 'boolean');
    for (const r of s.required ?? []) assert.ok(r in s.properties, `${tool.name} requires a declared ${r}`);
    for (const [prop, spec] of Object.entries(s.properties ?? {})) {
      for (const k of Object.keys(spec)) assert.ok(PROP_KEYS.has(k), `${tool.name}.${prop} key ${k}`);
      if (spec.items) for (const k of Object.keys(spec.items)) assert.ok(ITEM_KEYS.has(k), `${tool.name}.${prop}.items key ${k}`);
      if (spec.pattern) new RegExp(spec.pattern);
    }
  }
});

test('every outputSchema passes checkSchema with a root object type, and every audience is valid', () => {
  for (const tool of manifest.mcp.tools) {
    assert.doesNotThrow(() => checkSchema(tool.outputSchema), `${tool.name} outputSchema`);
    assert.equal(tool.outputSchema.type, 'object');
    assert.ok(AUDIENCES.has(tool.audience), `${tool.name} audience`);
    assert.ok(tool.description.length > 0);
  }
});

test('CHECK_WAIT_MS stays below mcp.timeoutMs, which stays within cc MCP_TIMEOUT_CAP', () => {
  assert.ok(CHECK_WAIT_MS < manifest.mcp.timeoutMs);
  assert.ok(manifest.mcp.timeoutMs <= MCP_TIMEOUT_CAP);
  assert.equal(manifest.mcp.endpoint, '/api/mcp');
  assert.equal(manifest.backend.healthPath, '/api/health');
});

test('the run_check description states the wait window CHECK_WAIT_MS sets', () => {
  const tool = manifest.mcp.tools.find((t) => t.name === 'run_check');
  assert.match(tool.description, new RegExp(`${CHECK_WAIT_MS / 1000} s`));
});

test('no tool takes a command: no inputSchema has a shell, command or env property, and start_run takes params as an object', () => {
  for (const tool of manifest.mcp.tools) {
    for (const forbidden of ['shell', 'command', 'env']) assert.equal(forbidden in (tool.inputSchema.properties ?? {}), false, `${tool.name} must not take ${forbidden}`);
  }
  const startRun = manifest.mcp.tools.find((t) => t.name === 'start_run');
  assert.equal(startRun.inputSchema.properties.params.type, 'object');
  assert.equal((startRun.inputSchema.required ?? []).includes('params'), false);
});
