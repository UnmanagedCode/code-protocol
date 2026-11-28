import type { ReactNode } from 'react';

/**
 * The phase board beside (lg and up) or above the step-details panel, filling the rest of the view.
 * The board scrolls on both axes, so its horizontal scrollbar sits at the pane's bottom edge whatever the
 * phases' height. Every level sets an explicit min height: an automatic one would pull the board's content
 * height up the chain and bring the floating scrollbar back.
 */
export function BoardLayout({ board, details }: { board: ReactNode; details: ReactNode }) {
  return (
    <div className="flex min-h-64 flex-1 flex-col gap-4 lg:flex-row">
      <div role="group" aria-label="Phases" className="flex min-h-64 w-full min-w-0 flex-1 items-start gap-4 overflow-auto pb-2">{board}</div>
      <aside aria-label="Step details" className="w-full min-w-0 shrink-0 rounded-lg border bg-card p-4 text-card-foreground lg:max-h-full lg:w-96 lg:self-start lg:overflow-y-auto">{details}</aside>
    </div>
  );
}
