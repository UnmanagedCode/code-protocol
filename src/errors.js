// A refusal: a stable `code` callers branch on, a human message, optional details.
// MCP replies carry it as {error, code, details?} with HTTP 200; the HTTP API
// answers it with HTTP_STATUS[code].
export class CodedError extends Error {
  constructor(code, message, details) {
    super(message);
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

export const HTTP_STATUS = Object.freeze({
  INVALID_ARGUMENT: 400,
  PAYLOAD_TOO_LARGE: 413,
  DEFINITION_INVALID: 400,
  ARTIFACT_INVALID: 400,
  ARTIFACTS_REQUIRED: 400,
  CALLER_ANONYMOUS: 403,
  NOT_CONDUCTOR: 403,
  NOT_ASSIGNED_CONDUCTOR: 403,
  NOT_WORKER: 403,
  HUMAN_ONLY: 403,
  SUBMITTER_CANNOT_ATTEST: 403,
  ARTIFACT_TARGET_FORBIDDEN: 403,
  PROTOCOL_UNKNOWN: 404,
  RUN_UNKNOWN: 404,
  STEP_UNKNOWN: 404,
  ITEM_UNKNOWN: 404,
  OPTION_UNKNOWN: 404,
  PHASE_LOCKED: 409,
  DEPS_INCOMPLETE: 409,
  INVALID_TRANSITION: 409,
  NO_PENDING_PROOF: 409,
  ALREADY_ATTESTED: 409,
  QUORUM_CLOSED: 409,
  CHECKLIST_INCOMPLETE: 409,
  CHECK_RUNNING: 409,
  WRONG_STEP_TYPE: 409,
  DERIVED_STEP: 409,
  ASSIGNED_ELSEWHERE: 409,
  REVISION_CONFLICT: 409,
  PROTOCOL_IN_USE: 409,
  CHILD_RUN: 409,
  TARGET_MISSING: 409,
  STEP_SKIPPED: 409,
  CONDITION_PENDING: 409,
  DECISION_FINAL: 409,
  ARTIFACT_UNREADABLE: 422,
  CONDUCTOR_UNAVAILABLE: 502,
  TOO_MANY_STREAMS: 503,
  INTERNAL: 500,
});

export function statusFor(code) {
  return Object.hasOwn(HTTP_STATUS, code) ? HTTP_STATUS[code] : 500;
}
