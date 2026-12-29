import assert from "node:assert/strict";
import { test } from "node:test";
import { compact } from "./AuditView";

const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;

test("a change to the order of the discounts names the list alone: a rule recorded as moved may be a neighbour of the one dragged", () => {
  const one = { rule_name: "Discounts", moved: "Staff meal", rule_kind: "discount", rule_ids: ["promo:a", "seed:staff-meal"], moved_ids: ["seed:staff-meal"], priority_by_rule_key: { "seed:staff-meal": { from: 20, to: 10 } } };
  const two = { rule_name: "Fees", moved: "Delivery fee, Deposit", rule_kind: "fee", rule_ids: ["a", "b"], moved_ids: ["a", "b"], priority_by_rule_key: { a: { from: 20, to: 10 }, b: { from: 10, to: 20 } } };
  assert.equal(compact({ details: one, target_label: null, value_kind: null }, money), "Discounts");
  assert.equal(compact({ details: two, target_label: null, value_kind: null }, money), "Fees");
});
