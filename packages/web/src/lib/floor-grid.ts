/**
 * The floor plan's grid, shared by the back office's editor and the POS floor, so both show a plan over the same cells.
 * Grid units are what the API stores.
 */

/** The grid a table can be placed on, in grid units (the POS lays the same plan across the same 24 columns). */
export const COLS = 24;
export const ROWS = 14;

export type Box = { x: number; y: number; w: number; h: number };
/** The part of the grid on show, in grid units: from column x0 and row y0, cols wide and rows tall. */
export type View = { x0: number; y0: number; cols: number; rows: number };

/** Empty cells shown around the pieces on every side the grid allows. */
export const MARGIN = 2;

export const overlaps = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/**
 * What the pieces need on show: their bounding box with MARGIN empty cells round it (inside the grid), with no minimum.
 * A window that already holds this does not need to grow.
 */
export function planNeeds(pieces: Box[], view: View): View {
  if (pieces.length === 0) return view;
  const x0 = Math.max(0, Math.min(...pieces.map((t) => t.x)) - MARGIN);
  const y0 = Math.max(0, Math.min(...pieces.map((t) => t.y)) - MARGIN);
  const x1 = Math.max(...pieces.map((t) => t.x + t.w));
  const y1 = Math.max(...pieces.map((t) => t.y + t.h));
  return { x0, y0, cols: Math.min(Math.max(COLS, x1), x1 + MARGIN) - x0, rows: Math.min(Math.max(ROWS, y1), y1 + MARGIN) - y0 };
}
