import { CodedError } from './errors.js';
import * as L from './limits.js';

// Artifact input → verified ArtifactRecord. A file artifact is a live pointer
// (no commit pinning); a line range is snapshotted at submit time so accepted
// evidence stays readable when the file later changes.

const FILE_KEYS = new Set(['path', 'lines', 'project', 'worktree']);
const CONTENT_KEYS = new Set(['content', 'label']);
const LINES_RE = /^(\d+)(?:-(\d+))?$/;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function invalid(index, message) {
  return new CodedError('ARTIFACT_INVALID', `artifacts[${index}]: ${message}`, { index, message });
}

function parseLines(v, index) {
  const m = typeof v === 'string' ? LINES_RE.exec(v) : null;
  if (!m) throw invalid(index, 'lines must be "N" or "A-B"');
  const start = Number(m[1]);
  const end = m[2] === undefined ? start : Number(m[2]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) throw invalid(index, 'line numbers are too large');
  if (start < 1 || end < start) throw invalid(index, 'lines must satisfy 1 <= A <= B');
  if (end - start + 1 > L.SNAPSHOT_MAX_LINES) throw invalid(index, `a line range spans at most ${L.SNAPSHOT_MAX_LINES} lines`);
  return { start, end };
}

function parsePath(p, index) {
  if (typeof p !== 'string' || p === '' || p.length > L.PATH_MAX_CHARS) throw invalid(index, `path must be a non-empty string of at most ${L.PATH_MAX_CHARS} characters`);
  if (p.startsWith('/') || p.includes('\0') || p.includes('\\')) throw invalid(index, 'path must be relative to the project or worktree');
  if (p.split('/').includes('..')) throw invalid(index, 'path must not contain a .. segment');
  return p;
}

const optName = (v, key, index) => {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string' || v.trim() === '' || v.length > L.TITLE_MAX_CHARS) throw invalid(index, `${key} must be a non-empty name`);
  return v;
};

// Shape check of the caller's artifacts array (absent = none).
export function parseArtifacts(input) {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) throw new CodedError('ARTIFACT_INVALID', 'artifacts must be an array', { index: null, message: 'artifacts must be an array' });
  if (input.length > L.ARTIFACTS_MAX) throw invalid(L.ARTIFACTS_MAX, `at most ${L.ARTIFACTS_MAX} artifacts`);
  let contentChars = 0;
  return input.map((a, index) => {
    if (!isObj(a)) throw invalid(index, 'must be an object');
    if ('path' in a && 'content' in a) throw invalid(index, 'give either path or content, not both');
    if ('path' in a) {
      for (const k of Object.keys(a)) if (!FILE_KEYS.has(k)) throw invalid(index, `unknown key '${k}'`);
      return {
        kind: 'file',
        path: parsePath(a.path, index),
        lines: a.lines === undefined || a.lines === null ? null : parseLines(a.lines, index),
        project: optName(a.project, 'project', index),
        worktree: optName(a.worktree, 'worktree', index),
      };
    }
    if ('content' in a) {
      for (const k of Object.keys(a)) if (!CONTENT_KEYS.has(k)) throw invalid(index, `unknown key '${k}'`);
      if (typeof a.content !== 'string' || a.content === '' || a.content.length > L.CONTENT_ARTIFACT_MAX_CHARS) {
        throw invalid(index, `content must be a non-empty string of at most ${L.CONTENT_ARTIFACT_MAX_CHARS} characters`);
      }
      contentChars += a.content.length;
      if (contentChars > L.ARTIFACT_TEXT_TOTAL_MAX_CHARS) {
        throw invalid(index, `the artifact text of one submission (content and line snapshots) totals at most ${L.ARTIFACT_TEXT_TOTAL_MAX_CHARS} characters`);
      }
      if (a.label !== undefined && a.label !== null && (typeof a.label !== 'string' || a.label.length > L.TITLE_MAX_CHARS)) {
        throw invalid(index, `label must be a string of at most ${L.TITLE_MAX_CHARS} characters`);
      }
      return { kind: 'content', label: a.label ?? null, text: a.content };
    }
    throw invalid(index, 'must be {path, lines?, project?, worktree?} or {content, label?}');
  });
}

// A file artifact's target: its own project (worktree only if it names one), else
// the run's project and worktree. Only a privileged actor (the assigned conductor
// or a human) may point an artifact at a target other than the run's.
export function resolveArtifactTargets(parsed, run, { privileged }) {
  return parsed.map((a, index) => {
    if (a.kind !== 'file') return a;
    const project = a.project ?? run.project;
    const worktree = (a.worktree ?? (a.project ? null : run.worktree)) ?? null;
    if (!project) {
      throw new CodedError('TARGET_MISSING', `artifacts[${index}]: no project to read '${a.path}' in — name one on the artifact or the run`, { index });
    }
    if (!privileged && (project !== run.project || worktree !== (run.worktree ?? null))) {
      throw new CodedError('ARTIFACT_TARGET_FORBIDDEN', `artifacts[${index}]: only the assigned conductor or a human may reference files outside the run's target (${run.project}${run.worktree ? `/${run.worktree}` : ''})`, { index, project, worktree });
    }
    return { ...a, project, worktree };
  });
}

const execTarget = (a) => ({ project: a.project, ...(a.worktree ? { worktree: a.worktree } : {}) });

// Runs on the target system, in the project/worktree root, so it holds for remote
// systems too. $1 = relative path, $2/$3 = line range (empty: existence check
// only). The path is resolved with every symlink followed and must stay under the
// resolved root and be a regular file. Exit codes name the refusal (READ_REASONS).
export const READ_SCRIPT = [
  'root=$(pwd -P) || exit 90',
  'p=$(realpath -m -- "./$1") || exit 91',
  'case "$p" in "$root"/*) ;; *) exit 92 ;; esac',
  '[ -f "$p" ] || exit 93',
  '[ -r "$p" ] || exit 94',
  'if [ -n "$2" ]; then sed -n "$2,$3p" "$p" || exit 95; fi',
].join('\n');
const READ_REASONS = {
  90: 'the target root cannot be resolved',
  91: 'the path cannot be resolved',
  92: 'the path resolves outside the project/worktree root',
  93: 'not a regular file (missing, a directory or a special file)',
  94: 'the file is not readable',
  95: 'the file cannot be read',
};

function clip(text) {
  const buf = Buffer.from(text, 'utf8');
  if (buf.length <= L.SNAPSHOT_MAX_BYTES) return { text, truncated: false };
  return { text: buf.subarray(0, L.SNAPSHOT_MAX_BYTES).toString('utf8').replace(/�$/, ''), truncated: true };
}

// Verifies every file artifact through cc exec and snapshots line ranges.
// Throws ARTIFACT_UNREADABLE on the first one that cannot be read, and
// ARTIFACT_INVALID when snapshots push the submission's artifact text (content
// plus snapshots) past ARTIFACT_TEXT_TOTAL_MAX_CHARS.
export async function readArtifacts(cc, resolved, nowIso) {
  const out = [];
  let textChars = resolved.reduce((n, a) => n + (a.kind === 'content' ? a.text.length : 0), 0);
  for (const [index, a] of resolved.entries()) {
    if (a.kind !== 'file') { out.push(a); continue; }
    const argv = ['sh', '-c', READ_SCRIPT, 'sh', a.path, ...(a.lines ? [String(a.lines.start), String(a.lines.end)] : ['', ''])];
    let r;
    try {
      r = await cc.exec({ ...execTarget(a), argv, timeoutMs: L.ARTIFACT_EXEC_TIMEOUT_MS, maxOutputBytes: L.ARTIFACT_EXEC_MAX_OUTPUT_BYTES }, { timeoutMs: L.ARTIFACT_EXEC_TIMEOUT_MS + L.EXEC_FETCH_SLACK_MS });
    } catch (e) {
      throw new CodedError('ARTIFACT_UNREADABLE', `artifacts[${index}]: cannot read '${a.path}': ${e.message}`, { index, path: a.path, code: e.code ?? 'CONDUCTOR_UNAVAILABLE' });
    }
    const j = r.json ?? {};
    if (r.status !== 200 || j.exitCode !== 0) {
      const why = r.status !== 200 ? `${j.code ?? `HTTP ${r.status}`}: ${j.error ?? 'cc refused'}`
        : READ_REASONS[j.exitCode] ?? (Number.isInteger(j.exitCode) ? `the read exited ${j.exitCode}` : 'the read ended without an exit code (killed by a signal)');
      throw new CodedError('ARTIFACT_UNREADABLE', `artifacts[${index}]: cannot read '${a.path}': ${why}`, { index, path: a.path, reason: why, ...(r.status === 200 ? {} : { code: j.code ?? null }) });
    }
    let snapshot = null;
    if (a.lines) {
      const text = typeof j.stdout === 'string' ? j.stdout : '';
      if (text === '') throw new CodedError('ARTIFACT_UNREADABLE', `artifacts[${index}]: lines ${a.lines.start}-${a.lines.end} of '${a.path}' are empty or past the end of the file`, { index, path: a.path });
      snapshot = { ...clip(text), capturedAt: nowIso() };
      textChars += snapshot.text.length;
      if (textChars > L.ARTIFACT_TEXT_TOTAL_MAX_CHARS) {
        throw invalid(index, `the artifact text of one submission (content and line snapshots) totals at most ${L.ARTIFACT_TEXT_TOTAL_MAX_CHARS} characters`);
      }
    }
    out.push({ kind: 'file', project: a.project, worktree: a.worktree, path: a.path, lines: a.lines, snapshot });
  }
  return out;
}
