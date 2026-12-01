import assert from "node:assert/strict";
import { test } from "node:test";
import { opensLineSheet, releasableHeldIds } from "./waiting-lines";

// A staff steak held by hand, a sent soup, and a guest's QR round still waiting for staff (its lines are held too).
const lines = [
  { id: "staff-steak", status: "held" },
  { id: "staff-soup", status: "fired" },
  { id: "guest-cake", status: "held" },
  { id: "guest-tea", status: "pending" },
];
const waiting: ReadonlySet<string> = new Set(["guest-cake", "guest-tea"]);

test("Release all releases the order's own held lines and leaves a waiting QR round's lines alone", () => {
  assert.deepEqual(releasableHeldIds(lines, waiting), ["staff-steak"]);
  assert.deepEqual(releasableHeldIds(lines, new Set()), ["staff-steak", "guest-cake"]);
  assert.deepEqual(releasableHeldIds(lines.filter((l) => waiting.has(l.id)), waiting), []);
});

test("a waiting QR round's line opens no line sheet: Accept and Reject are the way to act on it", () => {
  assert.equal(opensLineSheet("guest-cake", "new", false, waiting), false);
  assert.equal(opensLineSheet("staff-steak", "held", false, waiting), true);
  assert.equal(opensLineSheet("staff-soup", "sent", false, waiting), true);
  assert.equal(opensLineSheet("staff-soup", "sent", true, waiting), false);
  assert.equal(opensLineSheet("staff-soup", "voided", false, waiting), false);
  assert.equal(opensLineSheet("staff-soup", "removed", false, waiting), false);
});
