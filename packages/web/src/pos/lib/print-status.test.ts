import assert from "node:assert/strict";
import { test } from "node:test";
import { roundPrintStatus } from "./print-status";
import { JOB_STATUS_LABEL, jobsForRound } from "../components/ReprintSheet";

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

test("a reprint asked for the next morning counts for the round it copies, though it is not among the round's own jobs", () => {
  const firedAt = "2026-11-28T20:00:00.000Z";
  const job = (id: string, status: string, created_at: string, reprint_of: string | null = null) => ({ id, status, created_at, reprint_of, kind: "kitchen" }) as unknown as Parameters<typeof jobsForRound>[0][number];
  const jobs = [job("a", "expired", "2026-11-28T20:00:01.000Z"), job("b", "printed", "2026-11-29T09:00:00.000Z", "a")];
  const mine = jobsForRound(jobs, firedAt);
  assert.deepEqual(mine.map((j) => j.id), ["a"]);
  assert.equal(roundPrintStatus(mine, new Set(), jobs), "printed");
  assert.equal(roundPrintStatus(mine, new Set(), [jobs[0]!, { ...jobs[1]!, status: "queued" }]), "waiting");
});
