import assert from "node:assert/strict";
import { test } from "node:test";
import { AUDIT_ACTIONS } from "@sail/shared";
import { AUDIT_FILTER_ACTIONS } from "./audit-filter";
import { auditActionLabel } from "./format";

test("the Action filter offers every action the register audits, once", () => {
  const missing = AUDIT_ACTIONS.filter((a) => !AUDIT_FILTER_ACTIONS.includes(a));
  assert.deepEqual(missing, [], `missing from the Action filter: ${missing.join(", ")}`);
  const unknown = AUDIT_FILTER_ACTIONS.filter((a) => !(AUDIT_ACTIONS as readonly string[]).includes(a));
  assert.deepEqual(unknown, [], `the register never records: ${unknown.join(", ")}`);
  assert.equal(new Set(AUDIT_FILTER_ACTIONS).size, AUDIT_FILTER_ACTIONS.length);
});

test("each action in the filter reads as words, and no two read the same", () => {
  const labels = AUDIT_FILTER_ACTIONS.map((action) => auditActionLabel(action));
  const repeated = labels.filter((l, i) => labels.indexOf(l) !== i);
  assert.deepEqual(repeated, []);
  for (const [i, l] of labels.entries()) assert.doesNotMatch(l, /\./, `${AUDIT_FILTER_ACTIONS[i]} reads as its raw key`);
});
