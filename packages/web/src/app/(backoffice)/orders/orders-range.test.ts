import assert from "node:assert/strict";
import { test } from "node:test";
import { rangeValid, shownOrders } from "./orders-range";

test("From after To is invalid; either end may be empty", () => {
  assert.equal(rangeValid("2026-12-10", "2026-12-09", "2026-12-12"), false);
  assert.equal(rangeValid("2026-12-09", "2026-12-10", "2026-12-12"), true);
  assert.equal(rangeValid("", "2026-12-10", "2026-12-12"), true);
  assert.equal(rangeValid("2026-12-10", "", "2026-12-12"), true);
});

test("From after today with To empty is the same invalid range, as an empty To is today", () => {
  assert.equal(rangeValid("2026-12-13", "", "2026-12-12"), false);
  assert.equal(rangeValid("2026-12-12", "", "2026-12-12"), true);
  // Until today is known the range waits rather than refuse.
  assert.equal(rangeValid("2026-12-13", "", null), true);
});

test("a list one past the limit shows the limit and says there is more; one at the limit does not", () => {
  const at = Array.from({ length: 3 }, (_, i) => i);
  assert.deepEqual(shownOrders(at, true, 3), { rows: [0, 1, 2], more: false });
  assert.deepEqual(shownOrders([...at, 3], true, 3), { rows: [0, 1, 2], more: true });
});

test("an invalid range shows no rows, so the last range's rows and counts do not stay", () => {
  assert.equal(shownOrders([1, 2], false, 3), undefined);
  assert.equal(shownOrders(undefined, true, 3), undefined);
});
