import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError } from "./api";
import type { Scope } from "./cookies";
import { scopeSaver, type SaveOutcome } from "./scope-save";

const at = (outletId: string): Scope => ({ brandId: "brand", outletId });
/** A save the test answers by hand, in any order. */
function manual() {
  const calls: { scope: Scope; resolve: () => void; reject: (e: unknown) => void }[] = [];
  const save = (scope: Scope) => new Promise<void>((resolve, reject) => calls.push({ scope, resolve, reject }));
  return { calls, save };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

test("quick choices are saved one at a time and end saved as the last: A, then B, then C sends A and then C", async () => {
  const { calls, save } = manual();
  const outcomes: SaveOutcome[] = [];
  const saver = scopeSaver(save, (o) => outcomes.push(o));
  saver.choose(at("a"));
  saver.choose(at("b"));
  saver.choose(at("c"));
  await tick();
  // B waited behind A and was overtaken by C before it was sent: nothing can land after C.
  assert.deepEqual(calls.map((c) => c.scope.outletId), ["a"]);
  calls[0]!.resolve();
  await tick();
  assert.deepEqual(calls.map((c) => c.scope.outletId), ["a", "c"]);
  // A's answer is out of date by then: only the newest choice is settled.
  assert.equal(outcomes.length, 0);
  assert.equal(saver.busy, true);
  calls[1]!.resolve();
  await tick();
  assert.deepEqual(outcomes, [{ scope: at("c"), ok: true }]);
  assert.equal(saver.busy, false);
});

test("a refused save settles with the route's answer; one overtaken by a newer choice does not", async () => {
  const { calls, save } = manual();
  const outcomes: SaveOutcome[] = [];
  const saver = scopeSaver(save, (o) => outcomes.push(o));
  saver.choose(at("a"));
  await tick();
  saver.choose(at("b"));
  calls[0]!.reject(new ApiError({ code: "unavailable", message: "The scope was not saved for your next sign-in", remedy: "Try again." }, 503));
  await tick();
  assert.equal(outcomes.length, 0);
  calls[1]!.reject(new ApiError({ code: "permission_denied", message: "Not your outlet" }, 403));
  await tick();
  assert.equal(outcomes.length, 1);
  const last = outcomes[0]!;
  assert.equal(last.ok, false);
  assert.equal(last.scope.outletId, "b");
  assert.equal(!last.ok && last.error.status, 403);
});

test("a save that cannot reach the app settles as a network error, not a thrown one", async () => {
  const outcomes: SaveOutcome[] = [];
  const saver = scopeSaver(() => Promise.reject(new TypeError("fetch failed")), (o) => outcomes.push(o));
  saver.choose(at("a"));
  await tick();
  await tick();
  assert.equal(outcomes.length, 1);
  assert.equal(!outcomes[0]!.ok && outcomes[0]!.error.code, "unavailable");
});
