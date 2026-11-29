import assert from "node:assert/strict";
import { test } from "node:test";
import { roundPrintStatus } from "./print-status";
import { JOB_STATUS_LABEL } from "../components/ReprintSheet";

test("an expired round reads as not printed, not waiting, until it is reprinted (review U6)", () => {
  const none = new Set<string>();
  assert.equal(roundPrintStatus([{ id: "a", status: "expired" }], none), "late");
  assert.equal(roundPrintStatus([{ id: "a", status: "printed" }, { id: "b", status: "expired" }], none), "late");
  // Reprinted: the reprint decides.
  assert.equal(roundPrintStatus([{ id: "a", status: "expired" }, { id: "b", status: "queued", reprint_of: "a" }], none), "waiting");
  assert.equal(roundPrintStatus([{ id: "a", status: "expired" }, { id: "b", status: "printed", reprint_of: "a" }], none), "printed");
  assert.equal(roundPrintStatus([{ id: "a", status: "queued" }], none), "waiting");
  assert.equal(roundPrintStatus([{ id: "a", status: "queued" }], new Set(["a"])), "late");
  assert.equal(roundPrintStatus([], none), null);
});

test("the reprint sheet names an expired ticket in words", () => {
  assert.equal(JOB_STATUS_LABEL.expired, "expired, not printed");
});
