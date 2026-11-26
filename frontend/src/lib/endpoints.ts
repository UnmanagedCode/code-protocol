// Every API path the UI calls, relative to the page (see api.ts). The single home
// of the backend's route names: docs/protocol.md → HTTP API.
const id = encodeURIComponent;

export type RunStatusFilter = 'active' | 'done' | 'all';
export type StepAction = 'signoff' | 'reopen' | 'check';

export const endpoints = {
  protocols: 'api/protocols',
  protocol: (protocolId: string) => `api/protocols/${id(protocolId)}`,
  runs: (status?: RunStatusFilter) => (status ? `api/runs?status=${status}` : 'api/runs'),
  run: (runId: string) => `api/runs/${id(runId)}`,
  runStep: (runId: string, stepId: string, action: StepAction) => `api/runs/${id(runId)}/steps/${id(stepId)}/${action}`,
  conductors: 'api/conductors',
  events: 'api/events',
};
