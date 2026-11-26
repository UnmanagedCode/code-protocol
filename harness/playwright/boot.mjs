// Boots this plugin's server.js on a free port against `conductorUrl` (the fake cc), with its data
// dir and PROJECTS_ROOT in a sandbox: the real ones are never touched. The server serves the BUILT
// UI, so frontend/dist must exist (`npm run harness` builds first).
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadHarness } from './codePlaywright.mjs';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export async function bootProtocol({ conductorUrl }) {
  if (!existsSync(path.join(REPO_ROOT, 'frontend', 'dist', 'index.html'))) {
    throw new Error('frontend/dist/index.html is missing: run `npm run prepare` (or `npm run harness`, which builds first)');
  }
  const { bootServer } = await loadHarness();
  return bootServer({
    cwd: REPO_ROOT,
    entry: 'server.js',
    env: { CONDUCTOR_URL: conductorUrl, CONDUCTOR_MCP_URL: `${conductorUrl}/mcp` },
    sandbox: { dirs: { CONDUCTOR_PLUGIN_DATA_DIR: 'data', PROJECTS_ROOT: 'projects' } },
    silent: true,
  });
}
