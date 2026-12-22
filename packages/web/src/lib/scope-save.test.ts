import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError } from "./api";
import type { Scope } from "./cookies";
import { choiceStamp, renderStands, scopeSaver, type SaveOutcome } from "./scope-save";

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
  calls[0]!.reject(new ApiError({ code: "unavailable", message: "Your brand and outlet choice was not saved for your next sign-in", remedy: "Try again." }, 503));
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

test("choices are stamped in order, even two in one millisecond", () => {
  const stamps = Array.from({ length: 50 }, () => choiceStamp());
  for (let i = 1; i < stamps.length; i++) assert.ok(stamps[i]! > stamps[i - 1]!);
  assert.ok(stamps[0]! >= Date.now() - 1000);
});

test("a server render's scope stands only when it is not older than the tab's newest choice", () => {
  // Brand 2 chosen at 100 and saved; its render is asked for. Outlet Y of brand 2 chosen at 200 and saved at once. The
  // render for brand 2 lands last, from the cookie as it was at 100: it does not put brand 2 back over Y.
  assert.equal(renderStands({ chosenAt: 100, followed: false }, { busy: false, chosenAt: 200 }), false);
  // The render after Y's save (or any later one) carries Y's time: it stands.
  assert.equal(renderStands({ chosenAt: 200, followed: false }, { busy: false, chosenAt: 200 }), true);
  // A newer choice made elsewhere (another tab) stands too, as does the first render of a page with no choice yet.
  assert.equal(renderStands({ chosenAt: 300, followed: false }, { busy: false, chosenAt: 200 }), true);
  assert.equal(renderStands({ chosenAt: 0, followed: false }, { busy: false, chosenAt: 0 }), true);
  // While a choice is being saved, nothing the server rendered before it replaces it.
  assert.equal(renderStands({ chosenAt: 300, followed: false }, { busy: true, chosenAt: 200 }), false);
  // A link to another brand's outlet takes the page there, whatever was chosen before.
  assert.equal(renderStands({ chosenAt: 100, followed: true }, { busy: false, chosenAt: 200 }), true);
});
