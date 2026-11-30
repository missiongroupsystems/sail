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

/** A stand-in for a page element: what `querySelector` finds inside it, and its parent. */
type Node = { parentElement: Node | null; querySelector: (s: string) => unknown; querySelectorAll: (s: string) => unknown[] };
const node = (parentElement: Node | null, finds: (s: string) => unknown = () => null, all: unknown[] = []): Node => ({ parentElement, querySelector: finds, querySelectorAll: () => all });
const message = (scrolls: unknown[], label: string, textContent = "") => ({ textContent, scrollIntoView: (o: unknown) => scrolls.push([label, o]) });

test("a refusal under a field is brought into view in the same call that marks it, not on a later frame", (t) => {
  const steps: string[] = [];
  const shown = { scrollIntoView: () => steps.push("scrolled") };
  const dialog = node(null, (s) => (s === '[name="pin"]' ? input : null));
  const wrap = node(dialog, (s) => (s === '[slot="errorMessage"]' && steps.includes("marked pin") ? shown : null));
  const input = node(wrap);
  stub(t, {
    document: { querySelector: (s: string) => (s === '[role="dialog"]' ? dialog : null) },
    // A frame that ran before React rendered the error found nothing, and the refusal stayed below the fold.
    requestAnimationFrame: () => assert.fail("the scroll must not wait for a frame"),
  });

  const marked = applyServerErrors((name) => steps.push(`marked ${String(name)}`), refusal, ["name", "pin"]);

  assert.equal(marked, 1);
  assert.deepEqual(steps, ["marked pin", "scrolled"]);
});

test("the refused field's message is brought into view, not an older message on a field above it", (t) => {
  const scrolls: unknown[] = [];
  const stale = message(scrolls, "name");
  const pinMessage = message(scrolls, "pin");
  // The dialog's first message is the stale one under Name; the refusal is under the PIN further down.
  const dialog = node(null, (s) => (s === '[name="pin"]' ? input : s === '[slot="errorMessage"]' ? stale : null));
  const wrap = node(dialog, (s) => (s === '[slot="errorMessage"]' ? pinMessage : null));
  const box = node(wrap);
  const input = node(box);
  stub(t, { document: { querySelector: (s: string) => (s === '[role="dialog"]' ? dialog : null) } });

  applyServerErrors(() => {}, refusal, ["name", "pin"]);

  assert.deepEqual(scrolls.map((s) => (s as unknown[])[0]), ["pin"]);
});

test("a refused field that is not on the page scrolls nothing, not an unrelated message", (t) => {
  const scrolls: unknown[] = [];
  const stale = message(scrolls, "name");
  // The PIN field is not mounted (Team with "keep the current PIN"); only a stale message under Name is.
  const dialog = node(null, (s) => (s === '[slot="errorMessage"]' ? stale : null));
  stub(t, { document: { querySelector: (s: string) => (s === '[role="dialog"]' ? dialog : null) } });

  applyServerErrors(() => {}, refusal, ["name", "pin"]);

  assert.deepEqual(scrolls, []);
});

test("a refused field drawn without a name is found by the message it now shows", (t) => {
  const scrolls: unknown[] = [];
  const stale = message(scrolls, "name", "Enter a name");
  const shown = message(scrolls, "options", refusal.message);
  const dialog = node(null, (s) => (s === '[slot="errorMessage"]' ? stale : null), [stale, shown]);
  stub(t, { document: { querySelector: (s: string) => (s === '[role="dialog"]' ? dialog : null) } });

  applyServerErrors(() => {}, refusal, ["name", "pin"]);

  assert.deepEqual(scrolls.map((s) => (s as unknown[])[0]), ["options"]);
});

for (const [reduce, behavior] of [
  [true, "instant"],
  [false, "smooth"],
] as const) {
  test(`with reduced motion ${reduce ? "asked for" : "not asked for"}, the scroll is ${behavior}`, (t) => {
    const scrolls: unknown[] = [];
    const dialog = node(null, (s) => (s === '[name="pin"]' ? input : null));
    const wrap = node(dialog, (s) => (s === '[slot="errorMessage"]' ? message(scrolls, "pin") : null));
    const input = node(wrap);
    stub(t, {
      document: { querySelector: (s: string) => (s === '[role="dialog"]' ? dialog : null) },
      matchMedia: (q: string) => ({ matches: reduce && q === "(prefers-reduced-motion: reduce)" }),
    });

    applyServerErrors(() => {}, refusal, ["pin"]);

    assert.deepEqual(scrolls, [["pin", { block: "center", behavior }]]);
  });
}

test("a refusal that names no field of the form scrolls nothing", (t) => {
  stub(t, { document: { querySelector: () => assert.fail("nothing to bring into view") } });
  assert.equal(applyServerErrors(() => assert.fail("no field to mark"), refusal, ["name"]), 0);
});
