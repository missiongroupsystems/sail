import assert from "node:assert/strict";
import { test } from "node:test";
import { pageWords } from "./paging";

test("the board and Earlier days run oldest first: older to the left, newer to the right", () => {
  assert.deepEqual(pageWords("board"), { before: "older", after: "newer" });
  assert.deepEqual(pageWords("earlier"), { before: "older", after: "newer" });
});

test("the Bumped list runs latest first: newer to the left, older to the right", () => {
  assert.deepEqual(pageWords("done"), { before: "newer", after: "older" });
});
