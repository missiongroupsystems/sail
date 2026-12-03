/**
 * How a floor plan is fitted to the space it has. Tables keep the positions the register stores (x, y, w, h in grid
 * cells, the grid starting at 0,0); only the part of the grid on show, and the size of a cell in pixels, change.
 */

type Box = { x: number; y: number; w: number; h: number };
/** A run of grid cells by its outer edges: columns x0 to x1, rows y0 to y1. */
export type Extent = { x0: number; y0: number; x1: number; y1: number };

/** The grid cells the tables cover, as their outer edges; null for no tables. */
export function layoutBounds(tables: readonly Box[]): Extent | null {
  if (tables.length === 0) return null;
  return {
    x0: Math.min(...tables.map((t) => t.x)),
    y0: Math.min(...tables.map((t) => t.y)),
    x1: Math.max(...tables.map((t) => t.x + t.w)),
    y1: Math.max(...tables.map((t) => t.y + t.h)),
  };
}

/** The editor's fit: empty cells round the tables, and the smallest and largest cell in pixels. */
export const EDITOR_FIT = { margin: 2, minCell: 22, maxCell: 48 };

/**
 * The cells the editor must show: the tables' bounds with `margin` empty cells on every side, below 0 too, so a table
 * at 0,0 has room round it like any other, joined to what is already on show (`shown`). So the plan grows, from where
 * it is, as a table is dragged past its edge, and does not move or shrink while the area stays open. Null for no tables.
 */
export function editorExtent(tables: readonly Box[], shown: Extent | null, margin = EDITOR_FIT.margin): Extent | null {
  const b = layoutBounds(tables);
  if (!b) return null;
  const need = { x0: b.x0 - margin, y0: b.y0 - margin, x1: b.x1 + margin, y1: b.y1 + margin };
  if (!shown) return need;
  return { x0: Math.min(shown.x0, need.x0), y0: Math.min(shown.y0, need.y0), x1: Math.max(shown.x1, need.x1), y1: Math.max(shown.y1, need.y1) };
}

/** The cells a view shows, extra columns included: given back to `fitView` at the same size, it is the same view. */
export function viewExtent(v: FloorView): Extent {
  return { x0: v.x0, y0: v.y0, x1: v.x0 + v.cols, y1: v.y0 + v.rows };
}

export function sameExtent(a: Extent | null, b: Extent | null): boolean {
  if (!a || !b) return a === b;
  return Math.abs(a.x0 - b.x0) < 1e-6 && Math.abs(a.y0 - b.y0) < 1e-6 && Math.abs(a.x1 - b.x1) < 1e-6 && Math.abs(a.y1 - b.y1) < 1e-6;
}

export type FloorView = {
  /**
   * The grid position at the view's top-left corner. It can be below 0 (the margin round a table at 0,0) and fall
   * between two cells (the plan centred in an odd number of extra columns).
   */
  x0: number;
  y0: number;
  /** Cells across and down; across, the extra columns can end in part of one. */
  cols: number;
  rows: number;
  /** A cell's side in pixels. */
  cell: number;
};

/**
 * `extent` in `width` × at most `maxHeight` pixels, at the largest cell that fits (up to `maxCell`). Width left over
 * at the largest cell becomes more empty columns, half on each side, so the plan stays centred and the view fills the
 * width. Below `minCell` the view keeps that size and is wider than `width`, for its frame to scroll.
 */
export function fitView(extent: Extent, width: number, maxHeight: number, fit = EDITOR_FIT): FloorView {
  const needCols = extent.x1 - extent.x0;
  const rows = extent.y1 - extent.y0;
  const cell = Math.max(fit.minCell, Math.min(fit.maxCell, width / needCols, maxHeight / rows));
  const cols = Math.max(needCols, width / cell);
  return { x0: extent.x0 - (cols - needCols) / 2, y0: extent.y0, cols, rows, cell };
}
