import type { ReactNode } from 'react';
import { Alert } from '@/components/ui/alert';
import type { Block } from '@/lib/branchLayout';
import { cn } from '@/lib/utils';
import { COL_SPAN, COL_START, GRID_COLS } from './layoutClasses';

export type ColumnState = 'chosen' | 'skipped' | 'pending';

export interface BranchRender {
  renderStep: (stepId: string) => ReactNode;
  decisionTitle: (decisionId: string) => string;
  optionLabel: (decisionId: string, optionId: string) => string;
  /** The run view: whether each option is the chosen one, skipped, or not decided yet. */
  columnState?: (decisionId: string, optionId: string) => ColumnState;
  /** The editor: a control under each column (its "Add step"). */
  columnFooter?: (decisionId: string, optionId: string) => ReactNode;
  /** The editor: warn when no column order fits (the run view shows the list without the warning). */
  showConflict?: boolean;
}

/** A phase's blocks in order: steps full width, branches as columns. */
export function BlockList({ blocks, r }: { blocks: Block[]; r: BranchRender }) {
  return <>{blocks.map((b) => <BlockView key={b.kind === 'step' ? b.stepId : `branch:${b.decisionId}`} block={b} r={r} />)}</>;
}

function BlockView({ block, r }: { block: Block; r: BranchRender }) {
  return block.kind === 'step' ? <>{r.renderStep(block.stepId)}</> : <BranchView block={block} r={r} />;
}

/**
 * One decision's branches. Every row is its own grid with the same column template, so columns line up from row to
 * row; a cell sits at its start column and spans its options. With no fitting column order the cells are a list.
 */
export function BranchView({ block, r }: { block: Extract<Block, { kind: 'branch' }>; r: BranchRender }) {
  const { decisionId: id, columns } = block;
  const title = r.decisionTitle(id);
  const cols = GRID_COLS[columns.length] ?? GRID_COLS[GRID_COLS.length - 1];
  const labels = (options: string[]) => options.map((o) => r.optionLabel(id, o)).join(', ');
  // One header per option: its label and, in a run, whether it was chosen, skipped or not decided yet.
  const header = (o: string) => {
    const state = r.columnState?.(id, o);
    return (
      <div
        key={o}
        data-option-id={o}
        data-column-state={state}
        data-arrow-obstacle
        className={cn(
          'min-w-0 rounded border px-2 py-1 text-xs font-medium',
          state === 'chosen' && 'border-success/60 bg-success/10',
          (state === 'skipped' || state === 'pending') && 'border-dashed border-muted-foreground/80 text-muted-foreground',
        )}
      >
        {r.optionLabel(id, o)}
        {state && state !== 'pending' && <span className="ml-1 font-normal">({state})</span>}
      </div>
    );
  };
  return (
    <div role="group" aria-label={`Branch: ${title}`} data-branch={id} className="grid min-w-0 gap-2 rounded-md border border-dashed p-2">
      {block.foreign && (
        <p data-arrow-obstacle className="text-xs text-muted-foreground">
          Branches of <span className="font-medium text-foreground">{title}</span> <span className="font-mono">{id}</span>
        </p>
      )}
      {block.conflict ? (
        <>
          {r.showConflict && (
            <Alert data-arrow-obstacle variant="warning" role="status">
              <p className="col-start-2">No column order keeps every multi-option step’s options side by side: {block.conflict.join(', ')}. Shown as a list.</p>
            </Alert>
          )}
          <div className="flex flex-wrap gap-2">{columns.map(header)}</div>
          {block.rows.map((row, i) => row.map((cell) => (
            <div key={`${i}`} className="grid min-w-0 gap-1">
              <p data-arrow-obstacle className="text-xs text-muted-foreground">on {labels(cell.options)}</p>
              <BlockView block={cell.block} r={r} />
            </div>
          )))}
          {r.columnFooter && <div className="flex flex-wrap gap-2">{columns.map((o) => <div key={o} data-arrow-obstacle className="min-w-0">{r.columnFooter!(id, o)}</div>)}</div>}
        </>
      ) : (
        <>
          <div className={cn('grid gap-2', cols)}>{columns.map(header)}</div>
          {block.rows.map((row, i) => (
            <div key={i} className={cn('grid gap-2', cols)}>
              {row.map((cell) => (
                <div key={cell.block.kind === 'step' ? cell.block.stepId : `branch:${cell.block.decisionId}`} data-cell={cell.options.join(' ')} className={cn('min-w-0', COL_START[cell.col + 1], COL_SPAN[cell.span])}>
                  <BlockView block={cell.block} r={r} />
                </div>
              ))}
            </div>
          ))}
          {r.columnFooter && (
            <div className={cn('grid gap-2', cols)}>
              {columns.map((o) => <div key={o} data-arrow-obstacle className="min-w-0">{r.columnFooter!(id, o)}</div>)}
            </div>
          )}
        </>
      )}
    </div>
  );
}
