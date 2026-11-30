import assert from "node:assert/strict";
import { test } from "node:test";
import { applyServerErrors } from "./server-errors";

/** Puts a browser global in place for one test; Node has neither `document` nor `requestAnimationFrame`. */
function stub(t: { after: (fn: () => void) => void }, globals: Record<string, unknown>) {
  Object.assign(globalThis, globals);
  t.after(() => {
    for (const k of Object.keys(globals)) delete (globalThis as Record<string, unknown>)[k];
  });
}

const refusal = { message: "Someone at this business already uses that PIN", details: { field: "pin" } };

test("a refusal under a field is brought into view in the same call that marks it, not on a later frame", (t) => {
  const steps: string[] = [];
  const shown = { scrollIntoView: () => steps.push("scrolled") };
  const dialog = { querySelector: (s: string) => (s === '[slot="errorMessage"]' && steps.includes("marked pin") ? shown : null) };
  stub(t, {
    document: { querySelector: (s: string) => (s === '[role="dialog"]' ? dialog : null) },
    // A frame that ran before React rendered the error found nothing, and the refusal stayed below the fold.
    requestAnimationFrame: () => assert.fail("the scroll must not wait for a frame"),
  });

  const marked = applyServerErrors((name) => steps.push(`marked ${String(name)}`), refusal, ["name", "pin"]);

  assert.equal(marked, 1);
  assert.deepEqual(steps, ["marked pin", "scrolled"]);
});

test("a refusal that names no field of the form scrolls nothing", (t) => {
  stub(t, { document: { querySelector: () => assert.fail("nothing to bring into view") } });
  assert.equal(applyServerErrors(() => assert.fail("no field to mark"), refusal, ["name"]), 0);
});
