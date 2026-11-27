// Literal class lookups for the branch grid, indexed 1..n. The CSP allows no inline style, and Tailwind only emits a
// class it finds written out, so every class the layout can need is spelled here. Plain data with no imports:
// tests/uiContract.test.mjs checks the tables against the backend's DECISION_OPTIONS_MAX.

export const GRID_COLS = ['', 'grid-cols-1', 'grid-cols-2', 'grid-cols-3', 'grid-cols-4', 'grid-cols-5', 'grid-cols-6'] as const;
export const COL_START = ['', 'col-start-1', 'col-start-2', 'col-start-3', 'col-start-4', 'col-start-5', 'col-start-6'] as const;
export const COL_SPAN = ['', 'col-span-1', 'col-span-2', 'col-span-3', 'col-span-4', 'col-span-5', 'col-span-6'] as const;

/** The most columns (options) one branch can have. */
export const MAX_COLUMNS = GRID_COLS.length - 1;

// A phase column's width by layout units: 14rem per unit plus 4rem of padding and gutter (1 unit is the plain w-72).
const PHASE_WIDTH = ['', 'w-72', 'w-[32rem]', 'w-[46rem]', 'w-[60rem]', 'w-[74rem]', 'w-[88rem]', 'w-[102rem]', 'w-[116rem]'] as const;
/** Wider layouts take the widest class; their columns shrink and text wraps. */
export const phaseWidth = (units: number): string => PHASE_WIDTH[Math.min(Math.max(1, units), PHASE_WIDTH.length - 1)]!;
