import assert from "node:assert/strict";
import { test } from "node:test";
import { makeLocaleFormat } from "@sail/ui";
import { formatFloatCounts } from "./format";

test("a float counted by denomination reads as count × money, largest first (user test T4 #4)", () => {
  const { money } = makeLocaleFormat({ currency: "SGD", currencyExponent: 2, locale: "en-SG", timeZone: "Asia/Singapore" });
  assert.equal(formatFloatCounts({ "500": 3, "10000": 2 }, money), `2 × ${money(10000, { dropZeroFraction: true })}, 3 × ${money(500, { dropZeroFraction: true })}`);
  assert.equal(formatFloatCounts({ "10000": 2 }, money), "2 × $100");
  assert.equal(formatFloatCounts({ "50": 4 }, money), "4 × $0.50");
});
