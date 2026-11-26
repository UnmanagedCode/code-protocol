import crypto from 'node:crypto';

// Server-generated record ids. They name record files, so the store checks every
// id against its regex before building a path (an id failing it is "unknown").
export const PROTOCOL_ID_RE = /^p-[0-9a-f]{10}$/;
export const RUN_ID_RE = /^r-[0-9a-f]{10}$/;
// Client-supplied phase, step and checklist item ids.
export const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;

const hex = () => crypto.randomBytes(5).toString('hex');
export const newProtocolId = () => `p-${hex()}`;
export const newRunId = () => `r-${hex()}`;
export const newMessageId = () => `m-${hex()}`;
