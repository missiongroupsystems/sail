import assert from "node:assert/strict";
import { test } from "node:test";
import { reorderWrites } from "./reorder";

const list = (...sorts: number[]) => sorts.map((sort, i) => ({ id: `c${i}`, sort }));

test("a move one place in a dense list writes the two rows that changed", () => {
  assert.deepEqual(reorderWrites(list(0, 1, 2, 3, 4), 3, 2), [{ id: "c3", sort: 2 }, { id: "c2", sort: 3 }]);
  assert.deepEqual(reorderWrites(list(0, 1, 2, 3, 4), 0, 1), [{ id: "c1", sort: 0 }, { id: "c0", sort: 1 }]);
});

test("the first move after an import with spaced sorts writes two rows, not one per category", () => {
  assert.deepEqual(reorderWrites(list(10, 20, 30, 40, 50, 60), 4, 3), [{ id: "c4", sort: 40 }, { id: "c3", sort: 50 }]);
});

test("tied sorts are renumbered, writing only rows not already at their place", () => {
  assert.deepEqual(reorderWrites(list(0, 0, 0), 2, 1), [{ id: "c2", sort: 1 }, { id: "c1", sort: 2 }]);
});

test("a move to where the row already is writes nothing", () => {
  assert.deepEqual(reorderWrites(list(5, 7, 9), 1, 1), []);
});
