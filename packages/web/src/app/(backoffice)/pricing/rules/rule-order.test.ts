import assert from "node:assert/strict";
import { test } from "node:test";
import type { PricingRuleVersion } from "@/lib/api/types";
import { appliesToBrand, groupVersions, listOf, movedOrder, orderAfterDrop, seenVersions, withPending } from "./rule-order";

let n = 0;
const v = (rule_key: string, priority: number, extra: { kind?: "fee" | "discount"; version?: number; status?: PricingRuleVersion["status"]; brands?: string[]; level?: "line" | "order" } = {}) =>
  ({
    id: `v${++n}`,
    rule_key,
    version: extra.version ?? 1,
    status: extra.status ?? "active",
    archived: extra.status === "archived",
    effective_from: "2026-01-01T00:00:00Z",
    body: { kind: extra.kind ?? "discount", name: rule_key, calc: "percent", priority, ...(extra.level ? { level: extra.level } : {}), ...(extra.brands ? { conditions: { brand_ids: extra.brands } } : {}) },
  }) as unknown as PricingRuleVersion;

test("the list runs in the register's order: fees, then discounts on each line, then on the whole order; each by priority, then by key", () => {
  const rows = groupVersions([v("b", 50), v("a", 50), v("bill", 1, { level: "order" }), v("fee", 100, { kind: "fee" }), v("c", 10)]);
  assert.deepEqual(rows.map((r) => r.rule_key), ["fee", "c", "a", "b", "bill"]);
  assert.deepEqual(rows.map((r) => listOf(r.body)), ["fee", "line", "line", "line", "order"]);
  // A $ off the whole order is an order-level discount without saying so, as the register has it.
  assert.equal(listOf({ ...rows[1]!.body, calc: "fixed_per_order" }), "order");
});

test("archived rules, which apply nowhere, come after their list", () => {
  const rows = groupVersions([v("old", 1, { status: "archived" }), v("a", 10), v("b", 20)]);
  assert.deepEqual(rows.map((r) => r.rule_key), ["a", "b", "old"]);
});

test("a brand filter keeps the rules that name no brand and those that name it", () => {
  const [all, one, other] = groupVersions([v("all", 1), v("one", 2, { brands: ["b1"] }), v("other", 3, { brands: ["b2"] })]);
  assert.deepEqual([all, one, other].map((r) => appliesToBrand(r!, "b1")), [true, true, false]);
  assert.deepEqual([all, one, other].map((r) => appliesToBrand(r!, null)), [true, true, true]);
});

test("a drop moves the row before or after the target, and leaves archived rows out", () => {
  const list = groupVersions([v("a", 10), v("b", 20), v("c", 30), v("old", 40, { status: "archived" })]);
  assert.deepEqual(movedOrder(list, "c", "a", "before"), ["c", "a", "b"]);
  assert.deepEqual(movedOrder(list, "a", "c", "after"), ["b", "c", "a"]);
  assert.deepEqual(movedOrder(list, "a", "a", "after"), ["a", "b", "c"]);
  assert.deepEqual(movedOrder(list, "old", "a", "before"), ["a", "b", "c"]);
  assert.deepEqual(movedOrder(list, "a", "old", "after"), ["a", "b", "c"]);
});

test("with a brand filter, a drag moves only the dragged rule: the rules the person did not touch keep their places around hidden ones", () => {
  // The whole list is a, h1, b, h2, c; the filter shows a, b and c. Dragging c above a moves c alone.
  const versions = [v("a", 10), v("h1", 20, { brands: ["other"] }), v("b", 30), v("h2", 40, { brands: ["other"] }), v("c", 50), v("fee", 1, { kind: "fee" }), v("bill", 15, { level: "order" })];
  const sent = orderAfterDrop(versions, "c", "a", "before");
  assert.deepEqual(sent, { kind: "discount", list: "line", order: ["c", "a", "h1", "b", "h2"] });
  // Shown while it saves: the filtered rows in that order.
  const shown = groupVersions(versions).filter((r) => listOf(r.body) === "line" && appliesToBrand(r, "mine"));
  assert.deepEqual(withPending(shown, sent!.order).map((r) => r.rule_key), ["c", "a", "b"]);
  // A drop that changes nothing sends nothing.
  assert.equal(orderAfterDrop(versions, "a", "h1", "before"), null);
  // A rule cannot land in another list: an order-level discount dropped among line-level ones sends nothing.
  assert.equal(orderAfterDrop(versions, "bill", "a", "before"), null);
});

test("seen holds each rule of the kind that is not archived, at its newest version", () => {
  const seen = seenVersions([v("a", 10), v("a", 10, { version: 3, status: "scheduled" }), v("bill", 2, { level: "order" }), v("fee", 1, { kind: "fee" }), v("gone", 5, { status: "archived" })], "discount");
  assert.deepEqual(seen, { a: 3, bill: 1 });
});
