import type { ValidationError } from './types.ts';

// The server's DEFINITION_INVALID errors, placed where the editor shows them. An error whose
// path names no phase, step or step field is listed in `general`, so none is dropped.
export interface GroupedErrors {
  byPath: Map<string, string[]>;
  forStep(pi: number, si: number): string[];
  forPhase(pi: number): string[];
  /** The errors of declared param `i`, or of its `field` (`id`, `label`, `pattern`). */
  forParam(i: number, field?: string): string[];
  /** The step's errors whose first path segment after the step is not one of `fields` (or that sit on the step itself). */
  forStepExcept(pi: number, si: number, fields: readonly string[]): string[];
  /** The errors under a step's field, e.g. `command.shell`, `dependsOn`, `items[0].id`. */
  forField(pi: number, si: number, field: string): string[];
  general: string[];
}

const STEP_RE = /^phases\[(\d+)\]\.steps\[(\d+)\](?:\.(.+))?$/;
const PARAM_RE = /^params\[(\d+)\](?:\.(.+))?$/;
const PHASE_RE = /^phases\[(\d+)\](?:\.(?!steps\b)(.+))?$/;

/** Parses `details.errors` (anything else yields no errors). */
export function parseErrors(details: unknown): ValidationError[] {
  const list = (details as { errors?: unknown } | null | undefined)?.errors;
  if (!Array.isArray(list)) return [];
  return list.filter((e): e is ValidationError => !!e && typeof e === 'object' && typeof (e as ValidationError).message === 'string')
    .map((e) => ({ path: String(e.path ?? ''), code: String(e.code ?? ''), message: e.message }));
}

export function groupErrors(errors: readonly ValidationError[]): GroupedErrors {
  const byPath = new Map<string, string[]>();
  const general: string[] = [];
  for (const e of errors) {
    const text = `${e.path ? `${e.path}: ` : ''}${e.message}`;
    if (!STEP_RE.test(e.path) && !PHASE_RE.test(e.path) && !PARAM_RE.test(e.path)) general.push(text);
    (byPath.get(e.path) ?? byPath.set(e.path, []).get(e.path)!).push(e.message);
  }
  const collect = (match: (path: string) => boolean) => [...byPath].filter(([p]) => match(p)).flatMap(([, msgs]) => msgs);
  return {
    byPath,
    general,
    forStep: (pi, si) => collect((p) => { const m = STEP_RE.exec(p); return !!m && +m[1]! === pi && +m[2]! === si; }),
    forParam: (i, field) => collect((p) => {
      const m = PARAM_RE.exec(p);
      return !!m && +m[1]! === i && (field === undefined || m[2] === field);
    }),
    forPhase: (pi) => collect((p) => { const m = PHASE_RE.exec(p); return !!m && +m[1]! === pi; }),
    forStepExcept: (pi, si, fields) => collect((p) => {
      const m = STEP_RE.exec(p);
      if (!m || +m[1]! !== pi || +m[2]! !== si) return false;
      const head = m[3]?.split(/[.[]/)[0];
      return !head || !fields.includes(head);
    }),
    forField: (pi, si, field) => collect((p) => {
      const m = STEP_RE.exec(p);
      return !!m && +m[1]! === pi && +m[2]! === si && !!m[3] && (m[3] === field || m[3].startsWith(`${field}.`) || m[3].startsWith(`${field}[`));
    }),
  };
}
