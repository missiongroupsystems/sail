import assert from "node:assert/strict";
import { test } from "node:test";
import { makeLocaleFormat } from "@sail/ui";
import { balanceParts, cashDifferenceParts, formatCashDifference, formatFloatCounts } from "./format";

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
