import assert from "node:assert/strict";
import { test } from "node:test";
import type { PrintJob } from "../api/types";
import { leftLateList, nextLateTickets } from "./late-tickets";

const job = (id: string, status = "queued", more: Partial<PrintJob> = {}): PrintJob => ({ id, status, printer_id: "p1", reprint_of: null, rerouted_to: null, rerouted_from: null, ...more }) as PrintJob;
const NOW = 1_000;
const lateNow = (...jobs: PrintJob[]) => nextLateTickets(undefined, jobs, [], 0);

test("a late ticket that printed brings the line, and the time it was seen stays while nothing is late", () => {
  const before = lateNow(job("a"));
  assert.deepEqual(before.open, ["a"]);
  assert.deepEqual(leftLateList(before, []), ["a"]);
  const after = nextLateTickets(before, [], [job("a", "printed")], NOW);
  assert.deepEqual([after.open, after.recoveredAt], [[], NOW]);
  assert.equal(nextLateTickets(after, [], [], NOW + 500).recoveredAt, NOW);
  assert.equal(nextLateTickets(after, [job("b")], [], NOW + 500).recoveredAt, null, "a new late ticket takes the line away");
});

test("nothing was ever late: no line", () => {
  assert.equal(nextLateTickets(undefined, [], [], NOW).recoveredAt, null);
});

test("a moved ticket is waited for on its new printer, and through an undo back to the first", () => {
  const moved = job("a", "rerouted", { rerouted_to: "b" });
  let r = nextLateTickets(lateNow(job("a")), [], [moved, job("b")], NOW);
  assert.deepEqual([r.open, r.recoveredAt], [["a"], null]);
  r = nextLateTickets(r, [], [moved, job("b", "rerouted", { rerouted_to: "c" }), job("c")], NOW);
  assert.deepEqual([r.open, r.recoveredAt], [["a"], null]);
  // Late again on the first printer, then printed.
  r = nextLateTickets(r, [job("c")], [moved, job("b", "rerouted", { rerouted_to: "c" }), job("c")], NOW);
  assert.equal(r.recoveredAt, null);
  r = nextLateTickets(r, [], [moved, job("b", "rerouted", { rerouted_to: "c" }), job("c", "printed")], NOW);
  assert.deepEqual([r.open, r.recoveredAt], [[], NOW]);
});

test("a retried ticket is done when both it and the retry are", () => {
  let r = nextLateTickets(lateNow(job("a")), [], [job("a", "printed"), job("b", "queued", { reprint_of: "a" })], NOW);
  assert.equal(r.recoveredAt, null);
  r = nextLateTickets(r, [], [job("a", "printed"), job("b", "printed", { reprint_of: "a" })], NOW);
  assert.equal(r.recoveredAt, NOW);
});

test("one of several still waiting: no line until the last has printed", () => {
  let r = nextLateTickets(lateNow(job("a"), job("b")), [job("b")], [job("a", "printed"), job("b")], NOW);
  assert.deepEqual([r.open, r.recoveredAt], [["b"], null]);
  r = nextLateTickets(r, [], [job("a", "printed"), job("b", "printed")], NOW);
  assert.equal(r.recoveredAt, NOW);
});

test("an expired ticket never printed: no line, even when the others print later; a printed reprint stands for it", () => {
  const start = lateNow(job("a"), job("b"));
  let r = nextLateTickets(start, [job("b")], [job("a", "expired"), job("b")], NOW);
  r = nextLateTickets(r, [], [job("a", "expired"), job("b", "printed")], NOW);
  assert.deepEqual([r.open, r.lost, r.recoveredAt], [[], false, null]);
  assert.equal(nextLateTickets(lateNow(job("a")), [], [job("a", "expired"), job("c", "printed", { reprint_of: "a" })], NOW).recoveredAt, NOW);
});

test("the tickets could not be read, or one is no longer among them: never taken as printed", () => {
  const start = lateNow(job("a"));
  const failed = nextLateTickets(start, [], null, NOW);
  assert.deepEqual([failed.open, failed.recoveredAt], [["a"], null]);
  assert.equal(nextLateTickets(failed, [], [job("a", "printed")], NOW).recoveredAt, NOW);
  assert.deepEqual([nextLateTickets(start, [], [], NOW).open, nextLateTickets(start, [], [], NOW).recoveredAt], [[], null]);
});
