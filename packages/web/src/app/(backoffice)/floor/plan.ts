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
 * Where a move lands: the table's origin moved by the pointer's travel in cells, rounded to the nearest cell, kept on the
 * grid. Rounding the travel (not the table's edge) is what the editor always did, so a drag of N cells saves the same x
 * and y as before. Only the grid bounds a move: the window on show grows ahead of a table taken towards its edge.
 */
export function snapMove(origin: Box, dx: number, dy: number): Box {
  return clampTable({ ...origin, x: origin.x + Math.round(dx), y: origin.y + Math.round(dy) });
}

/** Where a resize lands: the size changed by the pointer's travel in cells, rounded, at least a cell, up to the grid's edge. */
export function snapResize(origin: Box, dx: number, dy: number): Box {
  const w = Math.min(origin.w + Math.round(dx), Math.max(origin.w, COLS - origin.x));
  const h = Math.min(origin.h + Math.round(dy), Math.max(origin.h, ROWS - origin.y));
  return clampTable({ ...origin, w, h });
}

/** The live size (px) of a table being resized: it follows the pointer, at least a cell, and stops at the window's edge. */
export function liveSize(origin: Box, dx: number, dy: number, cell: number, view: View) {
  const i = inset(cell);
  const maxW = Math.max(origin.w, Math.min(COLS, view.x0 + view.cols) - origin.x) * cell;
  const maxH = Math.max(origin.h, Math.min(ROWS, view.y0 + view.rows) - origin.y) * cell;
  return { width: Math.max(cell, Math.min(maxW, (origin.w + dx) * cell)) - 2 * i, height: Math.max(cell, Math.min(maxH, (origin.h + dy) * cell)) - 2 * i };
}

/**
 * A pointer's travel (cells) kept so the dragged table is drawn inside the window on show. It only bounds the drawing:
 * a table drawn at the window's edge while the window grows towards the pointer still lands under the pointer.
 */
export function clampTravel(origin: Box, dx: number, dy: number, view: View) {
  const keep = (d: number, at: number, size: number, lo: number, hi: number) => Math.max(Math.min(lo - at, 0), Math.min(Math.max(hi - at - size, 0), d));
  return { dx: keep(dx, origin.x, origin.w, view.x0, view.x0 + view.cols), dy: keep(dy, origin.y, origin.h, view.y0, view.y0 + view.rows) };
}

/** Whether the window shows all of the box. */
export const holds = (view: View, b: Box) => b.x >= view.x0 && b.y >= view.y0 && b.x + b.w <= view.x0 + view.cols && b.y + b.h <= view.y0 + view.rows;

/** A box drawn inside the window, if it fits there (a table bigger than the window stays where it is). */
export function inView(t: Box, view: View): Box {
  const x = t.w <= view.cols ? Math.max(view.x0, Math.min(view.x0 + view.cols - t.w, t.x)) : t.x;
  const y = t.h <= view.rows ? Math.max(view.y0, Math.min(view.y0 + view.rows - t.h, t.y)) : t.y;
  return { ...t, x, y };
}

/**
 * The free place for a new w × h table nearest to x,y (that place itself when it is free): what a table dropped from
 * the palette lands on, so it never covers a table. Ties go to the upper, then the left one. A full grid keeps x,y.
 */
export function nearestFree(taken: Box[], at: { x: number; y: number }, w: number, h: number): { x: number; y: number } {
  const want = clampTable({ ...at, w, h });
  let best: { x: number; y: number } | null = null;
  let far = Infinity;
  for (let y = 0; y + want.h <= ROWS; y++)
    for (let x = 0; x + want.w <= COLS; x++) {
      const d = (x - want.x) ** 2 + (y - want.y) ** 2;
      if (d < far && !taken.some((t) => overlaps({ x, y, w: want.w, h: want.h }, t))) [best, far] = [{ x, y }, d];
    }
  return best ?? { x: want.x, y: want.y };
}

/**
 * One step of the window growing during a drag towards what the table being dragged needs (`target`): each side that
 * must move goes half the way, at least a cell, so the plan opens out quickly but calmly. It never shrinks.
 */
export function growToward(view: View, target: View): View {
  const step = (d: number) => Math.max(1, Math.ceil(d / 2));
  const x0 = target.x0 < view.x0 ? view.x0 - step(view.x0 - target.x0) : view.x0;
  const y0 = target.y0 < view.y0 ? view.y0 - step(view.y0 - target.y0) : view.y0;
  const x1 = Math.max(view.x0 + view.cols, Math.min(target.x0 + target.cols, view.x0 + view.cols + step(target.x0 + target.cols - view.x0 - view.cols)));
  const y1 = Math.max(view.y0 + view.rows, Math.min(target.y0 + target.rows, view.y0 + view.rows + step(target.y0 + target.rows - view.y0 - view.rows)));
  return { x0, y0, cols: x1 - x0, rows: y1 - y0 };
}

export type Shape = "rect" | "square" | "round";
/** A ready-made table: what the palette offers to drag onto the plan. Only shapes the register already stores. A preset with a `kind` is a decor rectangle (seats 0). */
export type Preset = { id: string; label: string; shape: Shape; seats: number; w: number; h: number; kind?: "wall" | "bar" | "counter" | "pillar" };
export const PRESETS: readonly Preset[] = [
  { id: "square-2", label: "Square for 2", shape: "square", seats: 2, w: 2, h: 2 },
  { id: "square-4", label: "Square for 4", shape: "square", seats: 4, w: 3, h: 3 },
  { id: "round-4", label: "Round for 4", shape: "round", seats: 4, w: 3, h: 3 },
  { id: "long-6", label: "Long for 6", shape: "rect", seats: 6, w: 5, h: 3 },
  { id: "long-8", label: "Long for 8", shape: "rect", seats: 8, w: 6, h: 3 },
  { id: "bar-1", label: "Bar seat", shape: "round", seats: 1, w: 2, h: 2 },
];

/** Decor rectangles to add: drawn behind the tables, in one quiet colour; each kind only sets the size it starts at. */
export const DECOR_PRESETS: readonly Preset[] = [
  { id: "wall", label: "Wall", kind: "wall", shape: "rect", seats: 0, w: 6, h: 1 },
  { id: "bar", label: "Bar", kind: "bar", shape: "rect", seats: 0, w: 6, h: 2 },
  { id: "counter", label: "Counter", kind: "counter", shape: "rect", seats: 0, w: 4, h: 1 },
  { id: "pillar", label: "Pillar", kind: "pillar", shape: "rect", seats: 0, w: 1, h: 1 },
];

/** The next T number no table of the outlet has, so two areas do not both get a T1. */
export function nextName(names: string[], inArea: number): string {
  const taken = new Set(names.map((n) => n.trim().toLowerCase()));
  let n = inArea + 1;
  while (taken.has(`t${n}`)) n++;
  return `T${n}`;
}
