import assert from "node:assert/strict";
import { test } from "node:test";
import { COLS, MAX_CELL, MIN_CELL, PAD, PRESETS, ROWS, cellSize, clampTable, freeCell, joinViews, nextName, planNeeds, planView, snapMove, snapResize, tableRect, type Box } from "./plan";

// The owner's set-up: six 2 × 2 tables in two rows of three from 0,0 with a cell between, and one long table beside them.
const six: Box[] = [0, 3, 6].flatMap((x) => [0, 3].map((y) => ({ x, y, w: 2, h: 2 })));
const big: Box = { x: 9, y: 0, w: 14, h: 5 };

/** What the editor saved for a move before the plan followed the layout: the travel in cells of 1/24 of the width, rounded, clamped to the grid. */
const before = (t: Box, dx: number, dy: number) => clampTable({ ...t, x: t.x + Math.round(dx), y: t.y + Math.round(dy) });

test("the plan shows the tables' box with a margin, and no more of the grid", () => {
  assert.deepEqual(planView(six), { x0: 0, y0: 0, cols: 10, rows: 7 });
  assert.deepEqual(planView([...six, big]), { x0: 0, y0: 0, cols: 24, rows: 7 });
  // Tables away from the corner: two empty cells on every side.
  assert.deepEqual(planView([{ x: 8, y: 5, w: 2, h: 2 }, { x: 14, y: 8, w: 2, h: 2 }]), { x0: 6, y0: 3, cols: 12, rows: 9 });
});

test("an empty area and a single table still leave room to drop a table", () => {
  assert.deepEqual(planView([]), { x0: 0, y0: 0, cols: 10, rows: 6 });
  const one = planView([{ x: 22, y: 12, w: 2, h: 2 }]);
  assert.deepEqual(one, { x0: 14, y0: 8, cols: 10, rows: 6 });
});

test("a table saved past the grid's edge stays on show", () => {
  const v = planView([{ x: 30, y: 2, w: 2, h: 2 }]);
  assert.ok(v.x0 + v.cols >= 32);
});

test("a cell is drawn between the smallest and largest size, and the plan fits the width", () => {
  assert.equal(cellSize(planView(six), 2000), MAX_CELL);
  assert.equal(cellSize(planView([...six, big]), 300), MIN_CELL);
  const v = planView([...six, big]);
  const c = cellSize(v, 720);
  assert.ok(v.cols * c + 2 * PAD <= 720);
});

test("a table at 0,0 and one at the far edge are drawn inside the drawing, with room for the ring", () => {
  const v = planView([{ x: 0, y: 0, w: 2, h: 2 }, { x: COLS - 2, y: ROWS - 2, w: 2, h: 2 }]);
  const c = cellSize(v, 900);
  const a = tableRect({ x: 0, y: 0, w: 2, h: 2 }, v, c);
  const b = tableRect({ x: COLS - 2, y: ROWS - 2, w: 2, h: 2 }, v, c);
  // The ring reaches 4px past the table and the handle about 6px; PAD and the inset keep both off the frame.
  assert.ok(a.left + PAD >= 12 && a.top + PAD >= 12);
  assert.ok(v.cols * c - (b.left + b.width) + PAD >= 12);
  assert.ok(v.rows * c - (b.top + b.height) + PAD >= 12);
});

test("a drag of N cells saves exactly what it saved before", () => {
  const v = planView([...six, big]);
  const cell = 31;
  for (const t of six)
    for (const [dx, dy] of [[1, 0], [0, 1], [2, 1], [-1, 0], [3, 2], [0.4, 0.6], [1.49, -0.51]] as const) {
      const now = snapMove(t, dx * cell, dy * cell, cell, v);
      const was = before(t, dx, dy);
      // Inside the window on show the two agree; the window only stops a table leaving the drawing.
      if (was.x >= v.x0 && was.y >= v.y0 && was.x + was.w <= v.x0 + v.cols && was.y + was.h <= v.y0 + v.rows) assert.deepEqual(now, was, `${t.x},${t.y} by ${dx},${dy}`);
    }
});

test("a drop lands on whole cells and stays in the drawing", () => {
  const v = planView(six);
  const t = snapMove({ x: 0, y: 0, w: 2, h: 2 }, 1000, 1000, 40, v);
  assert.deepEqual(t, { x: v.x0 + v.cols - 2, y: v.y0 + v.rows - 2, w: 2, h: 2 });
  assert.deepEqual(snapMove({ x: 0, y: 0, w: 2, h: 2 }, -500, -500, 40, v), { x: 0, y: 0, w: 2, h: 2 });
  for (const [dx, dy] of [[13, 7], [57, 90], [-3, 22]] as const) {
    const r = snapMove({ x: 3, y: 3, w: 2, h: 2 }, dx, dy, 40, v);
    assert.ok(Number.isInteger(r.x) && Number.isInteger(r.y));
  }
});

test("a resize rounds to whole cells, at least one, and stops at the drawing's edge", () => {
  const v = planView(six);
  assert.deepEqual(snapResize({ x: 0, y: 0, w: 2, h: 2 }, 41, 79, 40, v), { x: 0, y: 0, w: 3, h: 4 });
  assert.deepEqual(snapResize({ x: 0, y: 0, w: 2, h: 2 }, -400, -400, 40, v), { x: 0, y: 0, w: 1, h: 1 });
  assert.deepEqual(snapResize({ x: 6, y: 3, w: 2, h: 2 }, 4000, 4000, 40, v), { x: 6, y: 3, w: v.cols - 6, h: v.rows - 3 });
});

test("the palette offers only shapes the register stores, each fitting the grid", () => {
  for (const p of PRESETS) {
    assert.ok(["rect", "square", "round"].includes(p.shape), p.id);
    assert.ok(p.w <= COLS && p.h <= ROWS && p.seats >= 1 && p.seats <= 99, p.id);
  }
  assert.deepEqual(PRESETS.map((p) => p.label), ["Square for 2", "Square for 4", "Round for 4", "Long for 6", "Long for 8", "Bar seat"]);
});

test("a new table goes to a free place and takes the next free T number", () => {
  const at = freeCell([...six, big], 3, 3);
  for (const t of [...six, big]) assert.ok(at.x >= t.x + t.w || t.x >= at.x + 3 || at.y >= t.y + t.h || t.y >= at.y + 3);
  assert.equal(nextName(["T1", "t2", "D1"], 2), "T3");
  assert.equal(nextName(["T3"], 2), "T4");
});

test("the window grows when a table is dragged outward and does not shrink or slide when one comes back in", () => {
  const open = planView(six);
  const out = [...six.slice(1), { x: 12, y: 8, w: 2, h: 2 }];
  assert.deepEqual(joinViews(open, planNeeds(out, open)), { x0: 0, y0: 0, cols: 16, rows: 12 });
  // Back in: the window keeps its size.
  assert.deepEqual(joinViews(open, planNeeds(six, open)), open);
  // A lone table dragged three cells right, still two cells from the edge: the window stays, so the table is seen to move.
  const one = planView([{ x: 2, y: 2, w: 2, h: 2 }]);
  assert.deepEqual(joinViews(one, planNeeds([{ x: 5, y: 2, w: 2, h: 2 }], one)), one);
  // Up against the edge, it grows by what the margin needs.
  assert.deepEqual(joinViews(one, planNeeds([{ x: 8, y: 2, w: 2, h: 2 }], one)), { x0: 0, y0: 0, cols: 12, rows: 6 });
});
