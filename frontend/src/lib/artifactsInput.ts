import type { ArtifactInput } from './types.ts';

// The sign-off form's artifact rows and the API's artifact input (docs/protocol.md → Artifact input).
export type ArtifactRow =
  | { kind: 'file'; path: string; lines: string; project: string; worktree: string }
  | { kind: 'content'; label: string; content: string };

export const blankRow = (kind: ArtifactRow['kind']): ArtifactRow =>
  (kind === 'file' ? { kind, path: '', lines: '', project: '', worktree: '' } : { kind, label: '', content: '' });

/** The API input for the rows; an empty optional field is omitted. */
export function toArtifactInput(rows: readonly ArtifactRow[]): ArtifactInput[] {
  return rows.map((r) => {
    if (r.kind === 'content') return { content: r.content, ...(r.label.trim() ? { label: r.label } : {}) };
    return {
      path: r.path,
      ...(r.lines.trim() ? { lines: r.lines.trim() } : {}),
      ...(r.project.trim() ? { project: r.project.trim() } : {}),
      ...(r.worktree.trim() ? { worktree: r.worktree.trim() } : {}),
    };
  });
}
