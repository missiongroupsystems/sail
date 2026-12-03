import assert from "node:assert/strict";
import { test } from "node:test";
import { keepWithinOutlet } from "./outlet-placeholder";

test("the outlet's own last figures stay while its filters change", () => {
  const keep = keepWithinOutlet("outlet-b");
  assert.deepEqual(keep([1, 2], { queryKey: ["shifts", "outlet-b", { status: "open" }] }), [1, 2]);
  assert.deepEqual(keep({ total: 5 }, { queryKey: ["reports", "sales", { outlet_id: "outlet-b", from: "2026-12-01" }] }), { total: 5 });
});

test("another outlet's figures never stand in while the new outlet loads", () => {
  const keep = keepWithinOutlet("outlet-b");
  assert.equal(keep([1, 2], { queryKey: ["shifts", "outlet-a", {}] }), undefined);
  assert.equal(keep({ total: 5 }, { queryKey: ["reports", "sales", { outlet_id: "outlet-a" }] }), undefined);
  assert.equal(keep([1], undefined), undefined);
  assert.equal(keepWithinOutlet(null)([1], { queryKey: ["shifts", "", {}] }), undefined);
});
