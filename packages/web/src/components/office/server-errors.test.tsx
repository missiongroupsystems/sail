import "../../../test/dom";
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { LocaleProvider, MoneyField, TextField } from "@sail/ui";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Controller, useForm, type FieldValues, type UseFormReturn } from "react-hook-form";
import { RhfSwitch, RhfTextField } from "../forms/fields";
import { applyServerErrors as apply } from "./server-errors";

/** Refuses a save as the page does: outside act(), so flushSync renders the marked fields there and then. */
const applyServerErrors: typeof apply = (...args) => {
  const g = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  g.IS_REACT_ACT_ENVIRONMENT = false;
  try {
    return apply(...args);
  } finally {
    g.IS_REACT_ACT_ENVIRONMENT = true;
  }
};

/**
 * These render real forms (react-hook-form and the ui fields) on a real DOM, refuse a save, and look at what was
 * scrolled into view and where the focus went.
 */
const refusal = (field: string, message = "Someone at this business already uses that PIN") => ({ message, details: { field } });

let roots: Root[] = [];
let scrolls: { el: Element; options: unknown }[] = [];
const realScroll = HTMLElement.prototype.scrollIntoView;
const realMatchMedia = window.matchMedia;
beforeEach(() => {
  scrolls = [];
  HTMLElement.prototype.scrollIntoView = function (options?: unknown) {
    scrolls.push({ el: this, options });
  };
});
afterEach(() => {
  for (const r of roots) act(() => r.unmount());
  roots = [];
  document.body.innerHTML = "";
  HTMLElement.prototype.scrollIntoView = realScroll;
  window.matchMedia = realMatchMedia;
});

/** Renders `fields` in a form inside a dialog (as a sheet draws it); returns the form and how to close the dialog. */
function sheet<T extends FieldValues>(defaultValues: T, fields: (form: UseFormReturn<T>) => ReactNode): { form: UseFormReturn<T>; close: () => void } {
  let form!: UseFormReturn<T>;
  function Form() {
    form = useForm<T>({ defaultValues: defaultValues as never });
    return (
      <div role="dialog">
        <form>{fields(form)}</form>
      </div>
    );
  }
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() =>
    root.render(
      <LocaleProvider settings={{ currency: "SGD", currencyExponent: 2, locale: "en-SG", timeZone: "Asia/Singapore" }}>
        <Form />
      </LocaleProvider>,
    ),
  );
  return {
    form,
    close: () => {
      act(() => root.unmount());
      roots = roots.filter((r) => r !== root);
    },
  };
}

const messageOf = (input: Element | null) => input?.closest(".flex")?.querySelector('[slot="errorMessage"]');
/** What was scrolled into view, as markup: a failed comparison of DOM nodes themselves walks the whole page. */
const describe = (el: Element | null | undefined) => (el ? el.outerHTML.slice(0, 200) : String(el));
const assertScrolled = (...els: (Element | null | undefined)[]) => {
  for (const el of els) assert.ok(el, "the element expected to be scrolled to is on the page");
  assert.deepEqual(scrolls.map((s) => describe(s.el)), els.map(describe));
  scrolls.forEach((s, i) => assert.ok(s.el === els[i]));
};
const assertFocused = (el: Element | null | undefined, label = "") => assert.ok(el && document.activeElement === el, `${label} focus is on ${describe(document.activeElement)}, not ${describe(el)}`);
const stale = <T extends FieldValues>(form: UseFormReturn<T>, name: string, message: string) => act(() => form.setError(name as never, { type: "manual", message }));

test("a refusal under a field is brought into view in the same call that marks it, not on a later frame", () => {
  const { form } = sheet({ name: "", pin: "" }, (f) => (
    <>
      <RhfTextField control={f.control} name="name" label="Name" />
      <RhfTextField control={f.control} name="pin" label="PIN" />
    </>
  ));
  // A frame that ran before React rendered the error found nothing, and the refusal stayed below the fold.
  const raf = window.requestAnimationFrame;
  window.requestAnimationFrame = () => assert.fail("the scroll must not wait for a frame");
  try {
    assert.equal(applyServerErrors(form.setError, refusal("pin"), ["name", "pin"]), 1);
  } finally {
    window.requestAnimationFrame = raf;
  }
  const message = messageOf(document.querySelector('input[name="pin"]'));
  assert.equal(message?.textContent, refusal("pin").message);
  assertScrolled(message);
});

test("the refused field's message is brought into view, not an older message on a field above it", () => {
  const { form } = sheet({ name: "", pin: "" }, (f) => (
    <>
      <RhfTextField control={f.control} name="name" label="Name" />
      <RhfTextField control={f.control} name="pin" label="PIN" />
    </>
  ));
  stale(form, "name", "Enter a name");
  applyServerErrors(form.setError, refusal("pin"), ["name", "pin"]);
  assertScrolled(messageOf(document.querySelector('input[name="pin"]')));
});

test("a refused field that is not on the page scrolls nothing, not an unrelated message", () => {
  // The PIN field is not mounted (Team with "keep the current PIN"); only a stale message under Name is.
  const { form } = sheet({ name: "", pin: "" }, (f) => <RhfTextField control={f.control} name="name" label="Name" />);
  stale(form, "name", "Enter a name");
  applyServerErrors(form.setError, refusal("pin"), ["name", "pin"]);
  assertScrolled();
});

/** A tax class's components: one controller for the list, its fields drawn without a name (as TaxClassesView does). */
function Components({ form }: { form: UseFormReturn<{ name: string; components: { bps: string }[] }> }) {
  const errors = form.formState.errors.components;
  return (
    <Controller
      control={form.control}
      name="components"
      render={({ field }) => (
        <div className="grid gap-3">
          {field.value.map((c, i) => (
            <TextField key={i} aria-label={`Component ${i + 1} rate`} value={c.bps} onChange={() => {}} isInvalid={!!errors?.[i]?.bps} errorMessage={errors?.[i]?.bps?.message} />
          ))}
        </div>
      )}
    />
  );
}

test("a refused field drawn without a name (components.0.bps) is found by the message it now shows", () => {
  const { form } = sheet({ name: "", components: [{ bps: "" }, { bps: "" }] }, (f) => (
    <>
      <RhfTextField control={f.control} name="name" label="Name" />
      <Components form={f} />
    </>
  ));
  stale(form, "name", "Enter a name");
  applyServerErrors(form.setError, { message: "Enter a rate", details: { issues: [{ path: ["components", 0, "bps"] }] } }, ["name", "components.0.bps", "components.1.bps"]);
  const shown = [...document.querySelectorAll('[slot="errorMessage"]')].find((m) => m.textContent === "Enter a rate");
  assert.ok(shown);
  assertScrolled(shown);
});

test("field names with dots, brackets and a quote are found, focused and brought into view", () => {
  for (const name of ['options[2].name', 'say "hi"']) {
    const { form, close } = sheet({ other: "", [name]: "" } as Record<string, string>, (f) => (
      <>
        <RhfTextField control={f.control} name="other" label="Other" />
        <RhfTextField control={f.control} name={name} label="Refused" />
      </>
    ));
    stale(form, "other", "Stale");
    scrolls = [];
    assert.equal(applyServerErrors(form.setError, refusal(name), ["other", name]), 1, name);
    const input = [...document.querySelectorAll("input")].find((i) => i.getAttribute("name") === name);
    assertFocused(input, name);
    assertScrolled(messageOf(input!));
    close();
  }
});

test("a refused field that draws no message of its own is brought into view itself, not a sibling's older message in the same grid", () => {
  // The per-order-type prices sit two to a row; Takeaway shows an older message, Dine in draws none of its own.
  const { form } = sheet({ prices: { dine_in: null as number | null, takeaway: null as number | null } }, (f) => (
    <div className="grid grid-cols-2 gap-3">
      <Controller control={f.control} name="prices.dine_in" render={({ field }) => <MoneyField ref={field.ref} name={field.name} label="Dine in" value={field.value} onChange={field.onChange} />} />
      <Controller
        control={f.control}
        name="prices.takeaway"
        render={({ field, fieldState }) => <MoneyField ref={field.ref} name={field.name} label="Takeaway" value={field.value} onChange={field.onChange} isInvalid={!!fieldState.error} errorMessage={fieldState.error?.message} />}
      />
    </div>
  ));
  stale(form, "prices.takeaway", "Enter an amount");
  applyServerErrors(form.setError, refusal("prices.dine_in", "Too high"), ["prices.dine_in", "prices.takeaway"]);
  assertScrolled(document.querySelector('input[name="prices.dine_in"]'));
});

test("a refused switch with no message, beside a field with an older one, is brought into view itself", () => {
  const { form } = sheet({ open_price: false, has_deposit: false, name: "" }, (f) => (
    <div className="grid gap-x-6 sm:grid-cols-2">
      <RhfSwitch control={f.control} name="open_price">
        Open price
      </RhfSwitch>
      <RhfTextField control={f.control} name="name" label="Name" />
    </div>
  ));
  stale(form, "name", "Enter a name");
  applyServerErrors(form.setError, refusal("open_price", "Not with a deposit"), ["open_price", "name"]);
  assertScrolled(document.querySelector('input[name="open_price"]'));
});

test("a refusal that arrives after its sheet was closed scrolls and focuses nothing in another open dialog", () => {
  const closed = sheet({ name: "" }, (f) => <RhfTextField control={f.control} name="name" label="Name" />);
  closed.close();
  const open = sheet({ name: "" }, (f) => <RhfTextField control={f.control} name="name" label="Name" />);
  stale(open.form, "name", "Enter a name");
  const before = document.activeElement;
  applyServerErrors(closed.form.setError, refusal("name", "That name is taken"), ["name"]);
  assertScrolled();
  assert.ok(document.activeElement === before, `focus moved to ${describe(document.activeElement)}`);
});

test("with two refused fields, the focus and the scroll go to the same one: the first that can take the focus", () => {
  const { form } = sheet({ name: "", components: [{ bps: "" }] }, (f) => (
    <>
      <Components form={f} />
      <RhfTextField control={f.control} name="name" label="Name" />
    </>
  ));
  const issues = [{ path: ["components", 0, "bps"], message: "Enter a rate" }, { path: ["name"], message: "That name is taken" }];
  assert.equal(applyServerErrors(form.setError, { message: "Enter a rate", details: { issues } }, ["name", "components.0.bps"]), 2);
  const input = document.querySelector('input[name="name"]');
  assertFocused(input);
  assertScrolled(messageOf(input));
});

test("two refused fields that can both take the focus: the first takes it and is the one brought into view", () => {
  const { form } = sheet({ name: "", pin: "" }, (f) => (
    <>
      <RhfTextField control={f.control} name="name" label="Name" />
      <RhfTextField control={f.control} name="pin" label="PIN" />
    </>
  ));
  const issues = [{ path: ["pin"], message: "PIN taken" }, { path: ["name"], message: "Name taken" }];
  applyServerErrors(form.setError, { message: "PIN taken", details: { issues } }, ["name", "pin"]);
  const pin = document.querySelector('input[name="pin"]');
  assertFocused(pin);
  assertScrolled(messageOf(pin));
});

for (const [reduce, behavior] of [
  [true, "auto"],
  [false, "smooth"],
] as const) {
  test(`with reduced motion ${reduce ? "asked for" : "not asked for"}, the scroll is ${behavior}`, () => {
    window.matchMedia = ((q: string) => ({ matches: reduce && q === "(prefers-reduced-motion: reduce)" })) as typeof window.matchMedia;
    const { form } = sheet({ pin: "" }, (f) => <RhfTextField control={f.control} name="pin" label="PIN" />);
    applyServerErrors(form.setError, refusal("pin"), ["pin"]);
    assert.deepEqual(
      scrolls.map((s) => s.options),
      [{ block: "center", behavior }],
    );
  });
}

test("a refusal that names no field of the form marks and scrolls nothing", () => {
  const { form } = sheet({ name: "" }, (f) => <RhfTextField control={f.control} name="name" label="Name" />);
  assert.equal(applyServerErrors(form.setError, refusal("pin"), ["name"]), 0);
  assertScrolled();
});
