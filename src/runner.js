import { CodedError } from './errors.js';
import * as L from './limits.js';

// Command checks. The command text and timeout come only from the run's
// snapshotted step definition: no tool or route accepts a command. Run
// parameters reach it only as `env` (data), never inside the shell text.

// Target: the step's own project (worktree only if it names one), else the run's
// current project/worktree — which PATCH /api/runs/:id can change.
export function resolveCommandTarget(command, run) {
  const project = command.project ?? run.project;
  const worktree = command.worktree ?? (command.project ? null : run.worktree);
  if (!project) throw new CodedError('TARGET_MISSING', 'no project to run the command in: name one on the step or the run');
  return { project, worktree: worktree ?? null };
}

export const commandTimeout = (command) => command.timeoutMs ?? L.COMMAND_DEFAULT_TIMEOUT_MS;

function tail(text) {
  const s = typeof text === 'string' ? text : '';
  const buf = Buffer.from(s, 'utf8');
  if (buf.length <= L.OUTPUT_TAIL_BYTES) return { tail: s, bytes: buf.length, truncated: false };
  return { tail: buf.subarray(buf.length - L.OUTPUT_TAIL_BYTES).toString('utf8').replace(/^�/, ''), bytes: buf.length, truncated: true };
}

// Runs the command through cc exec and resolves the finished part of a
// CheckResult: {status, exitCode, code, error, durationMs, stdoutTail, stderrTail,
// stdoutBytes, stderrBytes, truncated}. Never throws.
export async function executeCheck(cc, { shell, target, timeoutMs, env = {} }) {
  const body = {
    project: target.project,
    ...(target.worktree ? { worktree: target.worktree } : {}),
    shell,
    ...(Object.keys(env).length > 0 ? { env } : {}),
    timeoutMs,
    maxOutputBytes: L.COMMAND_MAX_OUTPUT_BYTES,
  };
  const empty = { stdoutTail: '', stderrTail: '', stdoutBytes: 0, stderrBytes: 0, truncated: { stdout: false, stderr: false } };
  let r;
  try {
    r = await cc.exec(body, { timeoutMs: timeoutMs + L.EXEC_FETCH_SLACK_MS });
  } catch (e) {
    return { status: 'failed', exitCode: null, code: 'CONDUCTOR_UNAVAILABLE', error: e.message, durationMs: null, ...empty };
  }
  const j = r.json && typeof r.json === 'object' ? r.json : {};
  const streams = () => {
    const out = tail(j.stdout);
    const err = tail(j.stderr);
    return {
      stdoutTail: out.tail, stderrTail: err.tail, stdoutBytes: out.bytes, stderrBytes: err.bytes,
      truncated: { stdout: out.truncated, stderr: err.truncated },
    };
  };
  const durationMs = Number.isFinite(j.durationMs) ? j.durationMs : null;
  if (r.status === 200 && 'exitCode' in j) {
    const exitCode = Number.isInteger(j.exitCode) ? j.exitCode : null;
    return {
      status: exitCode === 0 ? 'passed' : 'failed',
      exitCode,
      code: exitCode === null ? 'EXEC_NO_EXIT_CODE' : null,
      error: exitCode === null ? 'the command ended without an exit code (killed by a signal)' : null,
      durationMs,
      ...streams(),
    };
  }
  if (r.status === 504 && j.code === 'EXEC_TIMEOUT') {
    return { status: 'failed', exitCode: null, code: 'EXEC_TIMEOUT', error: j.error ?? 'the command timed out', durationMs, ...streams() };
  }
  return { status: 'failed', exitCode: null, code: j.code ?? `HTTP_${r.status}`, error: j.error ?? `cc answered ${r.status}`, durationMs, ...empty };
}
