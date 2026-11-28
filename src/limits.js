// Every numeric limit and tunable constant of the plugin — the single source.
// docs/protocol.md and README.md name these constants rather than restating them.

// Proof and artifacts
export const PROOF_MAX_CHARS = 20000;
export const REASON_MAX_CHARS = 4000;
export const ARTIFACTS_MAX = 20;
export const CONTENT_ARTIFACT_MAX_CHARS = 65536;
// Total artifact text one submission stores: content artifacts plus line
// snapshots. With PROOF_MAX_CHARS and the file artifact fields it keeps the
// worst-case JSON body (every char escaped to 6 bytes) under HTTP_BODY_MAX_BYTES
// (tests/limits.test.mjs pins it).
export const ARTIFACT_TEXT_TOTAL_MAX_CHARS = 131072;
export const PATH_MAX_CHARS = 1024;
export const SNAPSHOT_MAX_LINES = 500;
export const SNAPSHOT_MAX_BYTES = 65536;
// cc kills an exec whose output passes its maxOutputBytes and returns nothing, so a
// line read asks for far more than it keeps and clips locally to SNAPSHOT_MAX_BYTES.
export const ARTIFACT_EXEC_MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
export const ARTIFACT_EXEC_TIMEOUT_MS = 10000;

// Command checks
export const COMMAND_SHELL_MAX_CHARS = 4096;
export const COMMAND_DEFAULT_TIMEOUT_MS = 300000;
export const COMMAND_MIN_TIMEOUT_MS = 1000;
// Equals cc's EXEC_MAX_TIMEOUT_MS (cc src/hostExec.ts); cc refuses a longer timeout.
export const COMMAND_MAX_TIMEOUT_MS = 600000;
export const COMMAND_MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
export const OUTPUT_TAIL_BYTES = 16384;
// Extra time the exec fetch waits past the command's own timeout before aborting.
export const EXEC_FETCH_SLACK_MS = 30000;
// How long run_check waits for a result. Must stay below the manifest's
// mcp.timeoutMs (tests/manifest.test.mjs pins it).
export const CHECK_WAIT_MS = 100000;

// Conductor messaging
export const NOTIFY_RETRY_MS = 30000;
export const NOTIFY_MAX_ATTEMPTS = 20;
// A message waiting this long for a run with no assigned conductor is dropped.
export const NOTIFY_UNASSIGNED_TTL_MS = 7 * 24 * 60 * 60 * 1000;
// Run and step titles embedded in a message are cut to this many characters.
export const MESSAGE_TITLE_MAX_CHARS = 80;
// Deadline of every short cc call (send_prompt, instances).
export const CC_TIMEOUT_MS = 5000;

// Protocol definitions
export const PHASES_MAX = 50;
export const STEPS_PER_PHASE_MAX = 100;
export const ITEMS_MAX = 100;
export const QUORUM_MAX = 50;
// Options of one decision step. The page lays a decision's branches out as that
// many columns from fixed class lookups (the CSP allows no inline style).
export const DECISION_OPTIONS_MAX = 6;
export const TITLE_MAX_CHARS = 200;
export const TEXT_MAX_CHARS = 20000;

// Run parameters. cc turns a command's env overlay into a shell prelude
// `export NAME='…'`, and quoting grows a value by at most 4 bytes per character.
// The whole command must stay under Linux MAX_ARG_STRLEN (131072 bytes);
// tests/limits.test.mjs pins the worst case.
export const PARAMS_MAX = 20;
export const PARAM_VALUE_MAX_CHARS = 1000;
export const PARAM_PATTERN_MAX_CHARS = 500;

// Text views
export const TEXT_PROOF_PREVIEW_CHARS = 300;

// Step trails (src/trail.js)
export const TRAIL_MAX_ENTRIES = 100;
// Proof preview, artifact path and label length kept in a trail summary.
export const TRAIL_PREVIEW_CHARS = 300;
// Artifacts listed individually in a trail summary (the count covers the rest).
export const TRAIL_SUMMARY_ARTIFACTS = 5;

// HTTP API
export const HTTP_BODY_MAX_BYTES = 2 * 1024 * 1024;
// Concurrent GET /api/events streams; one more is refused TOO_MANY_STREAMS.
export const SSE_MAX_CLIENTS = 32;
