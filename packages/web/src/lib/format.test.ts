import assert from "node:assert/strict";
import { test } from "node:test";
import { EVENT_TYPES } from "@sail/shared";
import { makeLocaleFormat } from "@sail/ui";
import { auditActionLabel, auditTargetLabel, balanceParts, cashDifferenceParts, EVENT_LABEL, eventLabel, formatCashDifference, formatFloatCounts } from "./format";

test("a float counted by denomination reads as count × money, largest first (user test T4 #4)", () => {
  const { money } = makeLocaleFormat({ currency: "SGD", currencyExponent: 2, locale: "en-SG", timeZone: "Asia/Singapore" });
  assert.equal(formatFloatCounts({ "500": 3, "10000": 2 }, money), `2 × ${money(10000, { dropZeroFraction: true })}, 3 × ${money(500, { dropZeroFraction: true })}`);
  assert.equal(formatFloatCounts({ "10000": 2 }, money), "2 × $100");
  assert.equal(formatFloatCounts({ "50": 4 }, money), "4 × $0.50");
});

test("a cash difference says short or over in words, never by a minus sign alone", () => {
  const { money } = makeLocaleFormat({ currency: "SGD", currencyExponent: 2, locale: "en-SG", timeZone: "Asia/Singapore" });
  assert.equal(formatCashDifference(-500, money), "$5.00 short");
  assert.equal(formatCashDifference(500, money), "$5.00 over");
  assert.equal(formatCashDifference(0, money), "$0.00");
  assert.deepEqual(cashDifferenceParts(-1), { cents: 1, word: "short" });
  assert.deepEqual(cashDifferenceParts(0), { cents: 0, word: null });
});

test("a negative balance is owed to the guest, as a positive amount", () => {
  assert.deepEqual(balanceParts(-250), { owed: true, cents: 250 });
  assert.deepEqual(balanceParts(250), { owed: false, cents: 250 });
  assert.deepEqual(balanceParts(0), { owed: false, cents: 0 });
});

test("every event an order's history can show reads as words, never the register's key", () => {
  const orderish = /^(order|line|payment|payment_intent|check|checks|refund|kitchen_ticket|course|round|adjustment|invoice|receipt|service_request|guest_session)\./;
  // Each has words of its own: none falls through to the key with its dot and underscores swapped for spaces.
  for (const type of EVENT_TYPES.filter((t) => orderish.test(t))) assert.ok(EVENT_LABEL[type], type);
  assert.equal(eventLabel("order.status_changed", { from: "fired", to: "ready" }), "Ready");
  assert.equal(eventLabel("order.kitchen_progress", { action: "bump", status_from: "fired", status_to: "ready" }), "Ready (bumped on the kitchen display)");
  assert.equal(eventLabel("order.kitchen_progress", { action: "bump" }), "Bumped on the kitchen display");
  assert.equal(eventLabel("order.kitchen_progress", { action: "start" }), "Started in the kitchen");
  assert.equal(eventLabel("payment_intent.voided_not_applied"), "Card voided on the terminal only");
});

test("Activity says option group, as the Options page does", () => {
  assert.equal(auditActionLabel("modifier_groups.create"), "Added option group");
  assert.equal(auditActionLabel("modifier_groups.update"), "Changed option group");
  assert.equal(auditTargetLabel("modifier_group"), "Option group");
});
