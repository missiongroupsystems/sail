import assert from "node:assert/strict";
import { test } from "node:test";
import { COLS, MAX_CELL, MIN_CELL, PAD, PRESETS, ROWS, cellSize, clampTable, clampTravel, freeCell, growToward, inView, joinViews, nearestFree, nextName, overlaps, planNeeds, planView, sameView, snapMove, snapResize, tableRect, type Box, type View } from "./plan";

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
  for (const t of [...six, big])
    for (const [dx, dy] of [[1, 0], [0, 1], [2, 1], [-1, 0], [3, 2], [0.4, 0.6], [1.49, -0.51], [18, 10], [-30, 40]] as const) assert.deepEqual(snapMove(t, dx, dy), before(t, dx, dy), `${t.x},${t.y} by ${dx},${dy}`);
});

test("one long drag from a small window reaches any cell of the grid, as before", () => {
  const t = { x: 0, y: 0, w: 2, h: 2 };
  // An area with one table opens on a 10 × 6 window; the drag is bounded by the grid, not by the window.
  assert.deepEqual(planView([t]), { x0: 0, y0: 0, cols: 10, rows: 6 });
  assert.deepEqual(snapMove(t, 18, 10), { x: 18, y: 10, w: 2, h: 2 });
  assert.deepEqual(snapMove(t, 18, 10), before(t, 18, 10));
  // The far edge: column 22 and row 12 hold a 2 × 2 table; past them it stays on the grid.
  assert.deepEqual(snapMove(t, 22, 12), { x: 22, y: 12, w: 2, h: 2 });
  assert.deepEqual(snapMove(t, 40, 40), { x: 22, y: 12, w: 2, h: 2 });
  assert.deepEqual(snapMove({ x: 20, y: 10, w: 4, h: 4 }, -40, -40), { x: 0, y: 0, w: 4, h: 4 });
});

test("a drop lands on whole cells", () => {
  for (const [dx, dy] of [[0.3, 0.2], [1.4, 2.2], [-0.07, 0.6]] as const) {
    const r = snapMove({ x: 3, y: 3, w: 2, h: 2 }, dx, dy);
    assert.ok(Number.isInteger(r.x) && Number.isInteger(r.y));
  }
});

test("a resize rounds to whole cells, at least one, and stops at the grid's edge", () => {
  assert.deepEqual(snapResize({ x: 0, y: 0, w: 2, h: 2 }, 41 / 40, 79 / 40), { x: 0, y: 0, w: 3, h: 4 });
  assert.deepEqual(snapResize({ x: 0, y: 0, w: 2, h: 2 }, -10, -10), { x: 0, y: 0, w: 1, h: 1 });
  // From a small window to the grid's edge in one resize.
  assert.deepEqual(snapResize({ x: 0, y: 0, w: 2, h: 2 }, 30, 30), { x: 0, y: 0, w: COLS, h: ROWS });
  assert.deepEqual(snapResize({ x: 6, y: 3, w: 2, h: 2 }, 100, 100), { x: 6, y: 3, w: COLS - 6, h: ROWS - 3 });
  assert.deepEqual(snapResize({ x: 6, y: 3, w: 2, h: 2 }, 16, 9), { x: 6, y: 3, w: 18, h: 11 });
});

test("while a table is in hand the window grows towards it, a step at a time, up to the grid", () => {
  const t = { x: 0, y: 0, w: 2, h: 2 };
  let v = planView([t]);
  // Dragged to the far corner: what it needs there is the grid's whole width and height.
  const need = joinViews(v, planNeeds([snapMove(t, 22, 12)], v));
  assert.deepEqual(need, { x0: 0, y0: 0, cols: COLS, rows: ROWS });
  const steps: View[] = [];
  while (!sameView(v, need)) steps.push((v = growToward(v, need)));
  // A few calm steps, each wider than the last and never past what is needed.
  assert.ok(steps.length >= 3 && steps.length <= 6, `${steps.length} steps`);
  for (const [i, s] of steps.entries()) {
    assert.ok(s.cols <= COLS && s.rows <= ROWS);
    if (i) assert.ok(s.cols >= steps[i - 1]!.cols && s.rows >= steps[i - 1]!.rows);
  }
  // Towards the top-left too, from a window that starts away from the corner.
  const far = planView([{ x: 20, y: 10, w: 2, h: 2 }]);
  assert.deepEqual(growToward(far, { x0: 0, y0: 0, cols: COLS, rows: ROWS }), { x0: 7, y0: 4, cols: 17, rows: 10 });
  // Nothing needed, nothing changes.
  assert.deepEqual(growToward(far, far), far);
});

test("the table in hand is drawn inside the window while it grows", () => {
  const v = planView([{ x: 0, y: 0, w: 2, h: 2 }]);
  assert.deepEqual(clampTravel({ x: 0, y: 0, w: 2, h: 2 }, 18, 10, v), { dx: 8, dy: 4 });
  assert.deepEqual(clampTravel({ x: 0, y: 0, w: 2, h: 2 }, 3.4, 1.2, v), { dx: 3.4, dy: 1.2 });
  assert.deepEqual(inView({ x: 18, y: 10, w: 2, h: 2 }, v), { x: 8, y: 4, w: 2, h: 2 });
});

test("a table from the palette dropped on another lands on the nearest free place", () => {
  const a = { x: 0, y: 0, w: 2, h: 2 };
  const b = { x: 0, y: 3, w: 2, h: 2 };
  // Free: where it was dropped.
  assert.deepEqual(nearestFree([a, b], { x: 18, y: 10 }, 2, 2), { x: 18, y: 10 });
  // On A: the nearest free 2 × 2 is just to its right.
  assert.deepEqual(nearestFree([a, b], { x: 0, y: 0 }, 2, 2), { x: 2, y: 0 });
  assert.deepEqual(nearestFree([a, b], { x: 1, y: 3 }, 2, 2), { x: 2, y: 3 });
  // Off the grid's edge it is kept on the grid first.
  assert.deepEqual(nearestFree([a, b], { x: 30, y: 30 }, 3, 3), { x: 21, y: 11 });
  for (const at of [{ x: 0, y: 0 }, { x: 5, y: 2 }, { x: 10, y: 1 }]) {
    const r = nearestFree([...six, big], at, 3, 3);
    assert.ok(![...six, big].some((t) => overlaps({ ...r, w: 3, h: 3 }, t)), `${at.x},${at.y}`);
  }
  // A full grid leaves it where it was dropped.
  assert.deepEqual(nearestFree([{ x: 0, y: 0, w: COLS, h: ROWS }], { x: 4, y: 4 }, 2, 2), { x: 4, y: 4 });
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
