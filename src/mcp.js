import { CodedError } from './errors.js';
import { actorFromCaller } from './identity.js';
import { scrubDeep, terminalSafe } from './sanitize.js';
import * as V from './views.js';

// MCP dispatch: cc forwards {tool, arguments, caller, format}. A success is
// {structured} (json) or {text} (text); a refusal is {error, code, details?} with
// HTTP 200 in either format. Each handler picks its arguments explicitly, so an
// undeclared argument never reaches the engine.
function buildHandlers(engine) {
  const runView = (id) => ({ run: V.runView(engine, engine.getRun(id)) });
  const step = (r) => V.stepResult(engine, r);
  return {
    list_protocols: {
      run: () => ({ protocols: engine.listProtocols().map(V.protocolSummary) }),
      text: V.textProtocols,
    },
    describe_protocol: {
      run: (a) => ({ protocol: engine.getProtocol(a.protocolId) }),
      text: V.textProtocol,
    },
    start_run: {
      run: async (a, actor) => runView(await engine.startRun({ protocolId: a.protocolId, title: a.title, project: a.project, worktree: a.worktree, params: a.params }, actor)),
      text: V.textRun,
    },
    list_runs: {
      run: (a) => ({ runs: engine.listRuns(a.status ?? 'active').map((r) => V.runBrief(engine, r)) }),
      text: V.textRuns,
    },
    get_run: {
      run: (a) => {
        if (a.stepId === undefined) return runView(a.runId);
        const run = engine.getStep(a.runId, a.stepId);
        return { run: V.runBrief(engine, run), step: V.stepView(run, a.stepId, { trail: true }) };
      },
      text: (r) => (r.step ? V.textStep(r) : V.textRun(r)),
    },
    claim_run: {
      run: async (a, actor) => runView(await engine.claimRun(a.runId, { force: a.force }, actor)),
      text: V.textRun,
    },
    start_step: {
      run: async (a, actor) => step(await engine.startStep(a.runId, a.stepId, actor)),
      text: V.textStepResult,
    },
    submit_proof: {
      run: async (a, actor) => step(await engine.submitProof(a.runId, a.stepId, { itemId: a.itemId, option: a.option, proof: a.proof, artifacts: a.artifacts, accept: a.accept }, actor)),
      text: V.textStepResult,
    },
    review_proof: {
      run: async (a, actor) => step(await engine.reviewProof(a.runId, a.stepId, { itemId: a.itemId, verdict: a.verdict, reason: a.reason }, actor)),
      text: V.textStepResult,
    },
    attest: {
      run: async (a, actor) => step(await engine.attest(a.runId, a.stepId, { verdict: a.verdict, note: a.note }, actor)),
      text: V.textStepResult,
    },
    run_check: {
      run: async (a, actor) => step(await engine.runCheck(a.runId, a.stepId, actor)),
      text: V.textStepResult,
    },
    reopen_step: {
      run: async (a, actor) => step(await engine.reopen(a.runId, a.stepId, { itemId: a.itemId, reason: a.reason }, actor)),
      text: V.textStepResult,
    },
  };
}

const FORMATS = new Set(['text', 'json']);

// A refusal embeds caller input (ids, paths, names): its message and every
// string in its details are made terminal-safe, in both formats.
export const refusalBody = (e) => ({ error: terminalSafe(e.message), code: e.code, ...(e.details !== undefined ? { details: scrubDeep(e.details) } : {}) });

export function createMcp(engine, { log = console } = {}) {
  const handlers = buildHandlers(engine);
  return {
    // The dispatch map's tool names (tests compare them with the manifest).
    _toolNames: () => Object.keys(handlers),

    // Envelope problems → HTTP 400; everything else → 200.
    async handle(body) {
      const { tool, arguments: args, caller, format = 'text' } = body ?? {};
      if (typeof tool !== 'string' || tool.length === 0) return { status: 400, body: { error: 'tool is required and must be a non-empty string' } };
      if (!FORMATS.has(format)) return { status: 400, body: { error: 'format must be "text" or "json"' } };
      if (!Object.hasOwn(handlers, tool)) return { status: 200, body: { error: `unknown tool: ${terminalSafe(tool)}`, code: 'TOOL_UNKNOWN' } };
      const a = args !== null && typeof args === 'object' && !Array.isArray(args) ? args : {};
      try {
        const h = handlers[tool];
        const structured = await h.run(a, actorFromCaller(caller));
        return { status: 200, body: format === 'json' ? { structured } : { text: terminalSafe(h.text(structured)) } };
      } catch (e) {
        if (e instanceof CodedError) return { status: 200, body: refusalBody(e) };
        log.error(`code-protocol: tool ${tool} failed`, e);
        return { status: 200, body: { error: 'internal error (details in the plugin log)', code: 'INTERNAL' } };
      }
    },
  };
}
