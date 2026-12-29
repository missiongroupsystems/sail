import assert from "node:assert/strict";
import { test } from "node:test";
import { compact } from "./AuditView";

const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;

test("a change to the order of the discounts reads as the list and the rules moved, without its kind, keys or priorities", () => {
  const details = { rule_name: "Discounts", moved: "Staff meal", rule_kind: "discount", rule_ids: ["promo:a", "seed:staff-meal"], moved_ids: ["seed:staff-meal"], priority_by_rule_key: { "seed:staff-meal": { from: 20, to: 10 } } };
  assert.equal(compact({ details, target_label: null, value_kind: null }, money), "Discounts · Moved: Staff meal");
});

test("a drag that also renumbered its neighbours names the list alone, not rules nobody moved", () => {
  const details = { rule_name: "Discounts", moved: "Staff meal, Manager comp", rule_kind: "discount", rule_ids: ["a", "b"], moved_ids: ["a", "b"], priority_by_rule_key: { a: { from: 20, to: 10 }, b: { from: 10, to: 20 } } };
  assert.equal(compact({ details, target_label: null, value_kind: null }, money), "Discounts");
});
