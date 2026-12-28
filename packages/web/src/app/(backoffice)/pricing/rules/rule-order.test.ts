import assert from "node:assert/strict";
import { test } from "node:test";
import type { PricingRuleVersion } from "@/lib/api/types";
import { appliesToBrand, groupVersions, movedOrder, seenVersions, withPending } from "./rule-order";

let n = 0;
const v = (rule_key: string, priority: number, extra: { kind?: "fee" | "discount"; version?: number; status?: PricingRuleVersion["status"]; brands?: string[] } = {}) =>
  ({
    id: `v${++n}`,
    rule_key,
    version: extra.version ?? 1,
    status: extra.status ?? "active",
    archived: extra.status === "archived",
    effective_from: "2026-01-01T00:00:00Z",
    body: { kind: extra.kind ?? "discount", name: rule_key, priority, ...(extra.brands ? { conditions: { brand_ids: extra.brands } } : {}) },
  }) as unknown as PricingRuleVersion;

test("the list runs in the register's order: fees first, then by priority, then by key", () => {
  const rows = groupVersions([v("b", 50), v("a", 50), v("fee", 100, { kind: "fee" }), v("c", 10)]);
  assert.deepEqual(rows.map((r) => r.rule_key), ["fee", "c", "a", "b"]);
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
});

test("while a filtered drop saves, the shown rows swap the places they hold and the hidden ones stay put", () => {
  const list = groupVersions([v("a", 10), v("h", 20), v("b", 30)]);
  assert.deepEqual(withPending(list, ["b", "a"]).map((r) => r.rule_key), ["b", "h", "a"]);
});

test("seen holds each rule of the kind that is not archived, at its newest version", () => {
  const seen = seenVersions([v("a", 10), v("a", 10, { version: 3, status: "scheduled" }), v("fee", 1, { kind: "fee" }), v("gone", 5, { status: "archived" })], "discount");
  assert.deepEqual(seen, { a: 3 });
});
