import assert from "node:assert/strict";
import { test } from "node:test";
import { keepWithinBrand, keepWithinOutlet } from "./outlet-placeholder";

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

test("within one brand its last rows stay while paging and filters change; another brand's never stand in", () => {
  const keep = keepWithinBrand("brand-b");
  assert.deepEqual(keep([1, 2], { queryKey: ["products", { brand_id: "brand-b", q: "soup" }] }), [1, 2]);
  assert.deepEqual(keep([1], { queryKey: ["audit", { action: "order.void", brand_id: "brand-b" }] }), [1]);
  assert.equal(keep([1, 2], { queryKey: ["products", { brand_id: "brand-a" }] }), undefined);
  assert.equal(keep([1], { queryKey: ["audit", { brand_id: "brand-a" }] }), undefined);
  assert.equal(keep([1], undefined), undefined);
  // A merchant with no brands has no other brand's rows to show: its own stay while its filters change.
  assert.deepEqual(keepWithinBrand(null)([1], { queryKey: ["products", { q: "soup" }] }), [1]);
});
