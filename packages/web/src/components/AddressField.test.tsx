import { mount, options, settle, stubRegister, type } from "../../test/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import { act, useState } from "react";
import { api } from "@/lib/api.browser";
import { AddressField } from "./AddressField";

/**
 * The address field with address lookup: what is typed is always kept as typed, suggestions come 250 ms after the
 * last keystroke and only for the text as it stands, and choosing one fills the field with its label. With lookup off,
 * or when the register answers an error, it is the plain text field it always was.
 */

const LABEL = "10 HARBOUR AVENUE, HARBOUR VIEW TOWER, Singapore 018956";
const suggestion = (label: string) => ({ label, postal_code: null, block: null, road: null, building: null, lat: null, lng: null });

function Field({ lookup, onValue, initial = "" }: { lookup: boolean; onValue?: (v: string) => void; initial?: string }) {
  const [value, setValue] = useState(initial);
  return (
    <AddressField
      api={api}
      lookup={lookup}
      label="Address"
      multiline
      value={value}
      onChange={(v) => {
        setValue(v);
        onValue?.(v);
      }}
    />
  );
}
const field = () => document.querySelector<HTMLTextAreaElement>("textarea")!;
const key = (k: string) => act(async () => void field().dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })));
const focus = () => act(async () => field().focus());
const searches = (sent: { path: string }[]) => sent.filter((s) => s.path.startsWith("/v1/addresses/search"));
const asked = (sent: { path: string }[]) => searches(sent).map((s) => new URL(s.path, "http://x").searchParams.get("q"));
/** A register that answers each search with `answer(q)`, after `wait(q)` when given; keeps every request's signal. */
function searchRegister(answer: (q: string) => Response | object, wait?: (q: string) => Promise<void> | undefined) {
  const signals: { q: string; signal: AbortSignal }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(String(input), init);
    const q = new URL(request.url, "http://localhost:3000").searchParams.get("q") ?? "";
    signals.push({ q, signal: request.signal });
    await wait?.(q);
    const a = answer(q);
    return a instanceof Response ? a : new Response(JSON.stringify(a), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return signals;
}

test("with lookup off it is a plain text field and never asks for suggestions", async () => {
  const sent = stubRegister(() => ({ data: [suggestion(LABEL)] }));
  await mount(<Field lookup={false} />);
  await focus();
  await type("Address", "10 harbour");
  await settle(400);
  assert.equal(searches(sent).length, 0);
  assert.equal(field().getAttribute("role"), null);
  assert.equal(options().length, 0);
});

test("asks once, 250 ms after the last keystroke, and not for text under 3 characters", async () => {
  const sent = stubRegister(() => ({ data: [suggestion(LABEL)] }));
  await mount(<Field lookup />);
  await focus();
  await type("Address", "10");
  await settle(400);
  assert.equal(searches(sent).length, 0, "under 3 characters");
  await type("Address", "10 h");
  await settle(100);
  await type("Address", "10 har");
  await settle(100);
  assert.equal(searches(sent).length, 0, "still typing");
  await settle(250);
  assert.deepEqual(
    searches(sent).map((s) => new URL(s.path, "http://x").searchParams.get("q")),
    ["10 har"],
  );
  assert.deepEqual(
    options().map((o) => o.textContent),
    [LABEL],
  );
  assert.equal(field().getAttribute("role"), "combobox");
  assert.equal(field().getAttribute("aria-expanded"), "true");
  assert.equal(field().getAttribute("aria-controls"), document.querySelector('[role="listbox"]')!.id);
});

test("drops an answer to text that has since changed", async () => {
  let release!: () => void;
  const late = new Promise<void>((r) => (release = r));
  stubRegister(() => undefined);
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const q = new URL(input instanceof Request ? input.url : String(input), "http://localhost:3000").searchParams.get("q");
    if (q === "orchard") await late;
    return new Response(JSON.stringify({ data: [suggestion(`${q?.toUpperCase()} ROAD`)] }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  await mount(<Field lookup />);
  await focus();
  await type("Address", "orchard");
  await settle(300);
  await type("Address", "tampines");
  await settle(300);
  release();
  await settle(20);
  assert.deepEqual(
    options().map((o) => o.textContent),
    ["TAMPINES ROAD"],
  );
});

test("arrow keys and Enter choose a suggestion, which fills the field with its label", async () => {
  stubRegister(() => ({ data: [suggestion("8 HARBOUR AVENUE, Singapore 018955"), suggestion(LABEL)] }));
  const values: string[] = [];
  await mount(<Field lookup onValue={(v) => values.push(v)} />);
  await focus();
  await type("Address", "harbour");
  await settle(300);
  await key("ArrowDown");
  await key("ArrowDown");
  const active = field().getAttribute("aria-activedescendant");
  assert.ok(active);
  assert.equal(document.getElementById(active)!.textContent, LABEL);
  assert.equal(document.getElementById(active)!.getAttribute("aria-selected"), "true");
  await key("Enter");
  assert.equal(field().value, LABEL);
  assert.equal(values.at(-1), LABEL);
  assert.equal(options().length, 0, "the list closes on a choice");
  assert.equal(field().getAttribute("aria-expanded"), "false");
});

test("a tap chooses a suggestion", async () => {
  stubRegister(() => ({ data: [suggestion(LABEL)] }));
  await mount(<Field lookup />);
  await focus();
  await type("Address", "harbour");
  await settle(300);
  await act(async () => options()[0]!.click());
  assert.equal(field().value, LABEL);
});

test("Escape closes the list and keeps the text as typed; free text is saved as typed", async () => {
  stubRegister(() => ({ data: [suggestion(LABEL)] }));
  const values: string[] = [];
  await mount(<Field lookup onValue={(v) => values.push(v)} />);
  await focus();
  await type("Address", "Unit 3, back lane behind the market");
  await settle(300);
  assert.equal(options().length, 1);
  await key("Escape");
  assert.equal(options().length, 0);
  assert.equal(field().value, "Unit 3, back lane behind the market");
  assert.equal(values.at(-1), "Unit 3, back lane behind the market");
});

test("an error from the register shows nothing and keeps the text", async () => {
  stubRegister(() => new Response(JSON.stringify({ code: "rate_limited", message: "Too many address searches" }), { status: 429, headers: { "content-type": "application/json" } }));
  await mount(<Field lookup />);
  await focus();
  await type("Address", "harbour");
  await settle(300);
  assert.equal(options().length, 0);
  assert.equal(document.querySelector('[role="alert"]'), null);
  assert.equal(field().value, "harbour");
});

test("choosing a suggestion does not search again for the chosen label", async () => {
  const sent = stubRegister(() => ({ data: [suggestion(LABEL)] }));
  await mount(<Field lookup />);
  await focus();
  await type("Address", "harbour");
  await settle(300);
  assert.equal(searches(sent).length, 1);
  await key("ArrowDown");
  await key("Enter");
  assert.equal(field().value, LABEL);
  await settle(400);
  assert.equal(searches(sent).length, 1, "no search for the label just chosen");
});

test("keeps the previous suggestions while the next answer is on its way, and drops them under 3 characters", async () => {
  let release!: () => void;
  const late = new Promise<void>((r) => (release = r));
  stubRegister(() => undefined);
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const q = new URL(input instanceof Request ? input.url : String(input), "http://localhost:3000").searchParams.get("q");
    if (q === "harbour av") await late;
    return new Response(JSON.stringify({ data: [suggestion(`${q?.toUpperCase()} ROAD`)] }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  await mount(<Field lookup />);
  await focus();
  await type("Address", "harbour");
  await settle(300);
  await type("Address", "harbour av");
  await settle(300);
  assert.deepEqual(
    options().map((o) => o.textContent),
    ["HARBOUR ROAD"],
    "the previous list stays until the new answer",
  );
  release();
  await settle(20);
  assert.deepEqual(
    options().map((o) => o.textContent),
    ["HARBOUR AV ROAD"],
  );
  await type("Address", "ha");
  await settle(20);
  assert.equal(options().length, 0, "under 3 characters the list goes");
});

test("ArrowDown opens the list again after Escape in a multiline field", async () => {
  stubRegister(() => ({ data: [suggestion(LABEL)] }));
  await mount(<Field lookup />);
  await focus();
  await type("Address", "harbour");
  await settle(300);
  await key("Escape");
  assert.equal(options().length, 0);
  await key("ArrowDown");
  assert.equal(options().length, 1);
});

test("a hidden polite live region says how many suggestions there are", async () => {
  stubRegister(() => ({ data: [suggestion("8 HARBOUR AVENUE, Singapore 018955"), suggestion(LABEL)] }));
  await mount(<Field lookup />);
  await focus();
  const region = () => document.querySelector<HTMLElement>('[role="status"]');
  assert.ok(region());
  assert.equal(region()!.getAttribute("aria-live"), "polite");
  assert.match(region()!.className, /sr-only/);
  assert.equal(region()!.textContent, "");
  await type("Address", "harbour");
  await settle(300);
  assert.equal(region()!.textContent, "2 suggestions");
  await key("Escape");
  assert.equal(region()!.textContent, "");
});

test("never looks up a saved address the field opens with: only after an edit", async () => {
  const sent = stubRegister(() => ({ data: [suggestion(LABEL)] }));
  await mount(<Field lookup initial="10 Harbour Avenue, Harbour View Tower, Singapore 018956" />);
  await focus();
  await settle(400);
  assert.equal(searches(sent).length, 0, "the saved address is not sent");
  await type("Address", "10 Harbour Avenue, Harbour View");
  await settle(300);
  assert.deepEqual(asked(sent), ["10 Harbour Avenue, Harbour View"]);
});

test("sends only the first line, and nothing over 200 characters", async () => {
  const sent = stubRegister(() => ({ data: [suggestion(LABEL)] }));
  await mount(<Field lookup />);
  await focus();
  await type("Address", "2 harbour avenue\nCall on arrival, gate code 4411");
  await settle(300);
  assert.deepEqual(asked(sent), ["2 harbour avenue"]);
  await type("Address", "x".repeat(201));
  await settle(300);
  assert.equal(searches(sent).length, 1, "over the register's limit: no search");
  assert.equal(options().length, 0);
  assert.equal(field().value, "x".repeat(201));
});

test("a failed lookup clears the list instead of leaving the last one", async () => {
  searchRegister((q) => (q === "harbour" ? { data: [suggestion(LABEL)] } : new Response(JSON.stringify({ code: "rate_limited" }), { status: 429, headers: { "content-type": "application/json" } })));
  await mount(<Field lookup />);
  await focus();
  await type("Address", "harbour");
  await settle(300);
  assert.equal(options().length, 1);
  await type("Address", "harbour av");
  await settle(300);
  assert.equal(options().length, 0);
});

test("editing a chosen address does not bring the old list back while the next answer is on its way", async () => {
  let release!: () => void;
  const late = new Promise<void>((r) => (release = r));
  searchRegister((q) => ({ data: [suggestion(`${q.toUpperCase()} ROAD`), suggestion(LABEL)] }), (q) => (q === "harbour" ? undefined : late));
  await mount(<Field lookup />);
  await focus();
  await type("Address", "harbour");
  await settle(300);
  await key("ArrowDown");
  await key("Enter");
  await type("Address", `${LABEL} #05`);
  await settle(300);
  assert.equal(options().length, 0, "no stale list");
  release();
  await settle(20);
  assert.equal(options().length, 2);
});

test("cancels a request when the text changes, and when the field goes", async () => {
  const signals = searchRegister(() => ({ data: [] }), () => new Promise(() => {}));
  const { unmount } = await mount(<Field lookup />);
  await focus();
  await type("Address", "harbour");
  await settle(300);
  await type("Address", "harbour av");
  await settle(300);
  assert.deepEqual(
    signals.map((s) => [s.q, s.signal.aborted]),
    [
      ["harbour", true],
      ["harbour av", false],
    ],
  );
  await unmount();
  assert.equal(signals[1]!.signal.aborted, true);
});

test("leaves the keys to an input method while it composes", async () => {
  stubRegister(() => ({ data: [suggestion("8 HARBOUR AVENUE, Singapore 018955"), suggestion(LABEL)] }));
  await mount(<Field lookup />);
  await focus();
  await type("Address", "harbour");
  await settle(300);
  const composing = (k: string) => act(async () => void field().dispatchEvent(new KeyboardEvent("keydown", { key: k, isComposing: true, bubbles: true, cancelable: true })));
  await composing("ArrowDown");
  assert.equal(field().getAttribute("aria-activedescendant"), null);
  await key("ArrowDown");
  await composing("Enter");
  assert.equal(field().value, "harbour", "Enter confirms the composition, not a suggestion");
  assert.equal(options().length, 2);
});

test("brings the option the arrows move to into view", async () => {
  stubRegister(() => ({ data: Array.from({ length: 8 }, (_, i) => suggestion(`${i + 1} HARBOUR AVENUE, Singapore 01895${i}`)) }));
  const scrolled: Element[] = [];
  const original = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this);
  };
  try {
    await mount(<Field lookup />);
    await focus();
    await type("Address", "harbour");
    await settle(300);
    await key("ArrowUp");
    assert.equal(scrolled.at(-1)?.textContent, "8 HARBOUR AVENUE, Singapore 018957");
  } finally {
    Element.prototype.scrollIntoView = original;
  }
});

test("keeps the same field, and the focus, when lookup turns on", async () => {
  stubRegister(() => ({ data: [suggestion(LABEL)] }));
  const { rerender } = await mount(<Field lookup={false} />);
  await focus();
  const before = field();
  await rerender(<Field lookup />);
  assert.equal(field(), before);
  assert.equal(document.activeElement, before);
  assert.equal(field().getAttribute("role"), "combobox");
  await type("Address", "harbour");
  await settle(300);
  assert.equal(options().length, 1);
});
