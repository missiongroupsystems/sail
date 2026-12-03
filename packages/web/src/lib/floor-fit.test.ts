import assert from "node:assert/strict";
import { test } from "node:test";
import { EDITOR_FIT, editorExtent, fitView, layoutBounds, sameExtent, viewExtent } from "./floor-fit";

// A new outlet's first area: six 2 × 2 tables in two rows of three from 0,0, a cell apart.
const six = [0, 1, 2, 3, 4, 5].map((i) => ({ x: (i % 3) * 3, y: Math.floor(i / 3) * 3, w: 2, h: 2 }));
const { margin, minCell, maxCell } = EDITOR_FIT;

test("the bounds are the tables' outer edges, wherever the plan starts", () => {
  assert.deepEqual(layoutBounds(six), { x0: 0, y0: 0, x1: 8, y1: 5 });
  assert.deepEqual(layoutBounds(six.map((t) => ({ ...t, x: t.x + 10, y: t.y + 4 }))), { x0: 10, y0: 4, x1: 18, y1: 9 });
  assert.equal(layoutBounds([]), null);
});

test("six tables from 0,0 show with the margin on every side, centred, not in a corner of a 24 × 14 sheet", () => {
  const extent = editorExtent(six, null)!;
  assert.deepEqual(extent, { x0: -margin, y0: -margin, x1: 8 + margin, y1: 5 + margin });
  for (const width of [540, 720, 1200]) {
    const v = fitView(extent, width, 800);
    assert.ok(Math.abs(v.cols * v.cell - width) < 0.01, `fills ${width}px across`);
    assert.ok(v.cell >= minCell && v.cell <= maxCell, `cell ${v.cell}`);
    assert.equal(0 - v.x0, v.x0 + v.cols - 8, `centred across at ${width}px`);
    assert.ok(0 - v.x0 >= margin);
    assert.deepEqual([v.y0, v.rows], [-margin, 5 + 2 * margin], "the margin above and below, no more");
  }
  assert.equal(fitView(extent, 540, 800).cell, 540 / 12, "the plan and its margin alone fill a narrow space");
});

test("a short space makes the cells smaller, down to the smallest, then the view is wider than the space", () => {
  const tall = editorExtent([{ x: 0, y: 0, w: 2, h: 14 }], null)!;
  assert.equal(fitView(tall, 900, 360).cell, minCell, "18 rows in 360px would be 20px cells");
  const full = editorExtent([{ x: 0, y: 0, w: 24, h: 14 }], null)!;
  const v = fitView(full, 400, 800);
  assert.equal(v.cell, minCell);
  assert.equal(v.cols, 24 + 2 * margin);
  assert.ok(v.cols * v.cell > 400);
});

test("a table dragged outward grows what is shown from where it is; one moved back in leaves the plan where it was", () => {
  const width = 720;
  const first = fitView(editorExtent(six, null)!, width, 800);
  const shown = viewExtent(first);
  assert.deepEqual(fitView(shown, width, 800), first, "what is on show, fitted again, is the same view");
  // A cell further out, its margin still inside the extra columns already on show: nothing moves.
  const near = six.map((t, i) => (i === 2 ? { ...t, x: 7 } : t));
  assert.ok(sameExtent(editorExtent(near, shown), shown));
  // Past the edge: the plan grows to keep the margin, from its left and top edges, which stay where they were.
  const out = six.map((t, i) => (i === 5 ? { ...t, x: 14, y: 9 } : t));
  const grown = editorExtent(out, shown)!;
  assert.deepEqual(grown, { x0: shown.x0, y0: shown.y0, x1: 16 + margin, y1: 11 + margin });
  assert.equal(fitView(grown, width, 800).x0, shown.x0);
  // Back in: the plan keeps its size and place.
  assert.ok(sameExtent(editorExtent(six, grown), grown));
  assert.equal(editorExtent([], shown), null);
});
