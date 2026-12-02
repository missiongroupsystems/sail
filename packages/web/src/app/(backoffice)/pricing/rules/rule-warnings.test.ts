import assert from "node:assert/strict";
import { test } from "node:test";
import { ofSeverity } from "./rule-warnings";

const saved = ['blocking: "Cap check" has a cap ($1.00) below its minimum value ($5.00); the cap always wins.', 'advisory: "Delivery fee" is a fee with a minimum spend.', "A line with no severity."];

test("the blocking box holds only the blocking lines, without the machine word", () => {
  assert.deepEqual(ofSeverity(saved, "blocking"), ['"Cap check" has a cap ($1.00) below its minimum value ($5.00); the cap always wins.']);
});

test("the advisory box holds the rest, without the machine word", () => {
  assert.deepEqual(ofSeverity(saved, "advisory"), ['"Delivery fee" is a fee with a minimum spend.', "A line with no severity."]);
});
