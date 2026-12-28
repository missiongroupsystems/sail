import assert from "node:assert/strict";
import { test } from "node:test";
import { compact } from "./AuditView";

const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;

test("a change to the order of the discounts reads as the list and the rules moved, without its kind or keys", () => {
  const details = { rule_name: "Discounts", moved: "Staff meal", rule_kind: "discount", rule_ids: ["promo:a", "seed:staff-meal"], moved_ids: ["seed:staff-meal"] };
  assert.equal(compact({ details, target_label: null, value_kind: null }, money), "Discounts · Moved: Staff meal");
});
