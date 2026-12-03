/**
 * The floor editor's geometry, apart from React: which part of the grid the canvas shows, how big a cell is drawn,
 * and where a dragged table lands. Grid units are what the API stores; nothing here changes their meaning.
 */

/** The grid a table can be placed on, in grid units (the POS lays the same plan across the same 24 columns). */
export const COLS = 24;
export const ROWS = 14;

export type Box = { x: number; y: number; w: number; h: number };
/** The part of the grid on show, in grid units: from column x0 and row y0, cols wide and rows tall. */
export type View = { x0: number; y0: number; cols: number; rows: number };

/** Empty cells shown around the tables on every side the grid allows. */
export const MARGIN = 2;
/** The smallest window on the grid, so a plan of one table, or none, still has room to drop a table. */
export const MIN_VIEW = { cols: 10, rows: 6 };
/** A cell is drawn between these sizes (px): small enough for a whole plan, big enough to grab a table. */
export const MIN_CELL = 24;
export const MAX_CELL = 56;
/** The plan's drawing stays at most this tall (px) before cells get smaller. */
export const MAX_HEIGHT = 560;
/**
 * Space (px) between the canvas's frame and the first cell. A selected table's ring (2px, 2px out) and its resize
 * handle (a third of 16px out) reach about 6px past the table, and a table is drawn inside its cells, so this keeps
 * both well clear of the frame at column 0, row 0 and the far edges.
 */
export const PAD = 16;

export function clampTable(t: Box): Box {
  const w = Math.max(1, Math.min(COLS, t.w));
  const h = Math.max(1, Math.min(ROWS, t.h));
  return { x: Math.max(0, Math.min(COLS - w, t.x)), y: Math.max(0, Math.min(ROWS - h, t.y)), w, h };
}

export const overlaps = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/**
 * Where a new table of w × h goes: the first place on the grid that touches no table already there. It looks along
 * the plan's usual rhythm first (a column and a row of space between tables), then at every cell. A plan with no
 * room left gets it in the top-left corner, selected, to be dragged or resized.
 */
export function freeCell(taken: Box[], w = 2, h = 2): { x: number; y: number } {
  const free = (x: number, y: number) => x + w <= COLS && y + h <= ROWS && !taken.some((t) => overlaps({ x, y, w, h }, t));
  for (const [dx, dy] of [[w + 1, h], [1, 1]] as const) for (let y = 0; y + h <= ROWS; y += dy) for (let x = 0; x + w <= COLS; x += dx) if (free(x, y)) return { x, y };
  return { x: 0, y: 0 };
}

/** One axis of the window: the tables' span with a margin, at least `min` long, inside the grid where it can be. */
function span(lo: number, hi: number, grid: number, min: number): [number, number] {
  let a = Math.max(0, lo - MARGIN);
  let b = Math.min(Math.max(grid, hi), hi + MARGIN);
  // Grow to the minimum on the far side first, then the near side, never past the grid (or the furthest table).
  const end = Math.max(grid, hi);
  if (b - a < min) b = Math.min(end, a + min);
  if (b - a < min) a = Math.max(0, b - min);
  return [a, b - a];
}

/**
 * The window on the grid the canvas shows: the tables' bounding box with MARGIN empty cells round it, at least
 * MIN_VIEW, inside the grid. A table saved past the grid's edge (an import can do that) widens the window to it.
 */
export function planView(tables: Box[]): View {
  if (tables.length === 0) return { x0: 0, y0: 0, cols: MIN_VIEW.cols, rows: MIN_VIEW.rows };
  const [x0, cols] = span(Math.min(...tables.map((t) => t.x)), Math.max(...tables.map((t) => t.x + t.w)), COLS, MIN_VIEW.cols);
  const [y0, rows] = span(Math.min(...tables.map((t) => t.y)), Math.max(...tables.map((t) => t.y + t.h)), ROWS, MIN_VIEW.rows);
  return { x0, y0, cols, rows };
}

/**
 * What the tables need on show: their bounding box with MARGIN empty cells round it (inside the grid), with no minimum.
 * A window that already holds this does not need to grow.
 */
export function planNeeds(tables: Box[], view: View): View {
  if (tables.length === 0) return view;
  const x0 = Math.max(0, Math.min(...tables.map((t) => t.x)) - MARGIN);
  const y0 = Math.max(0, Math.min(...tables.map((t) => t.y)) - MARGIN);
  const x1 = Math.max(...tables.map((t) => t.x + t.w));
  const y1 = Math.max(...tables.map((t) => t.y + t.h));
  return { x0, y0, cols: Math.min(Math.max(COLS, x1), x1 + MARGIN) - x0, rows: Math.min(Math.max(ROWS, y1), y1 + MARGIN) - y0 };
}

export const sameView = (a: View, b: View) => a.x0 === b.x0 && a.y0 === b.y0 && a.cols === b.cols && a.rows === b.rows;

/** The smallest window holding both. */
export function joinViews(a: View, b: View): View {
  const x0 = Math.min(a.x0, b.x0);
  const y0 = Math.min(a.y0, b.y0);
  return { x0, y0, cols: Math.max(a.x0 + a.cols, b.x0 + b.cols) - x0, rows: Math.max(a.y0 + a.rows, b.y0 + b.rows) - y0 };
}

/** The cell size (px) for a window in a canvas `width` px wide: as big as fits across and under MAX_HEIGHT, within MIN_CELL..MAX_CELL. */
export function cellSize(view: View, width: number): number {
  const across = (width - 2 * PAD) / view.cols;
  const down = (MAX_HEIGHT - 2 * PAD) / view.rows;
  return Math.max(MIN_CELL, Math.min(MAX_CELL, Math.floor(Math.min(across, down))));
}

/** Space (px) inside a table's cells, so neighbours read apart; it shrinks with the cell. */
export const inset = (cell: number) => Math.max(3, Math.round(cell * 0.08));

/** A table's box in px inside the drawn grid (whose top-left is the window's first cell). */
export function tableRect(t: Box, view: View, cell: number) {
  const i = inset(cell);
  return { left: (t.x - view.x0) * cell + i, top: (t.y - view.y0) * cell + i, width: t.w * cell - 2 * i, height: t.h * cell - 2 * i };
}

/**
 * Where a move lands: the table's origin moved by the pointer's travel, rounded to the nearest cell, kept on the grid
 * and inside the window on show. Rounding the travel (not the table's edge) is what the editor always did, so a drag
 * of N cells saves the same x and y as before.
 */
export function snapMove(origin: Box, dxPx: number, dyPx: number, cell: number, view: View): Box {
  const next = clampTable({ ...origin, x: origin.x + Math.round(dxPx / cell), y: origin.y + Math.round(dyPx / cell) });
  return keepInView(next, view);
}

/** Where a resize lands: the size changed by the pointer's travel, rounded to the nearest cell, on the grid and in the window. */
export function snapResize(origin: Box, dxPx: number, dyPx: number, cell: number, view: View): Box {
  const w = Math.min(origin.w + Math.round(dxPx / cell), Math.max(origin.w, view.x0 + view.cols - origin.x));
  const h = Math.min(origin.h + Math.round(dyPx / cell), Math.max(origin.h, view.y0 + view.rows - origin.y));
  return clampTable({ ...origin, w, h });
}

/** The live size (px) of a table being resized: it follows the pointer, at least a cell, and stops at the window's edge. */
export function liveSize(origin: Box, dxPx: number, dyPx: number, cell: number, view: View) {
  const i = inset(cell);
  const maxW = Math.max(origin.w, view.x0 + view.cols - origin.x) * cell;
  const maxH = Math.max(origin.h, view.y0 + view.rows - origin.y) * cell;
  return { width: Math.max(cell, Math.min(maxW, origin.w * cell + dxPx)) - 2 * i, height: Math.max(cell, Math.min(maxH, origin.h * cell + dyPx)) - 2 * i };
}

/** A table moved inside the window, if it fits there; a table bigger than the window stays where the grid put it. */
function keepInView(t: Box, view: View): Box {
  const x = t.w <= view.cols ? Math.max(view.x0, Math.min(view.x0 + view.cols - t.w, t.x)) : t.x;
  const y = t.h <= view.rows ? Math.max(view.y0, Math.min(view.y0 + view.rows - t.h, t.y)) : t.y;
  return { ...t, x, y };
}

/** A pointer's travel (px) kept so the dragged table stays inside the drawn window. */
export function clampTravel(origin: Box, dxPx: number, dyPx: number, cell: number, view: View) {
  const minX = (view.x0 - origin.x) * cell;
  const maxX = (view.x0 + view.cols - origin.x - origin.w) * cell;
  const minY = (view.y0 - origin.y) * cell;
  const maxY = (view.y0 + view.rows - origin.y - origin.h) * cell;
  return { dx: Math.max(Math.min(minX, 0), Math.min(Math.max(maxX, 0), dxPx)), dy: Math.max(Math.min(minY, 0), Math.min(Math.max(maxY, 0), dyPx)) };
}

export type Shape = "rect" | "square" | "round";
/** A ready-made table: what the palette offers to drag onto the plan. Only shapes the register already stores. */
export type Preset = { id: string; label: string; shape: Shape; seats: number; w: number; h: number };
export const PRESETS: readonly Preset[] = [
  { id: "square-2", label: "Square for 2", shape: "square", seats: 2, w: 2, h: 2 },
  { id: "square-4", label: "Square for 4", shape: "square", seats: 4, w: 3, h: 3 },
  { id: "round-4", label: "Round for 4", shape: "round", seats: 4, w: 3, h: 3 },
  { id: "long-6", label: "Long for 6", shape: "rect", seats: 6, w: 5, h: 3 },
  { id: "long-8", label: "Long for 8", shape: "rect", seats: 8, w: 6, h: 3 },
  { id: "bar-1", label: "Bar seat", shape: "round", seats: 1, w: 2, h: 2 },
];

/** The next T number no table of the outlet has, so two areas do not both get a T1. */
export function nextName(names: string[], inArea: number): string {
  const taken = new Set(names.map((n) => n.trim().toLowerCase()));
  let n = inArea + 1;
  while (taken.has(`t${n}`)) n++;
  return `T${n}`;
}
