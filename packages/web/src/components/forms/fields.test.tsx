import "../../../test/dom";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { LocaleProvider, MoneyField } from "@sail/ui";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Controller, useForm, type UseFormReturn } from "react-hook-form";
import { RhfCheckboxGroup, RhfSelect, RhfSwitch, RhfTextField } from "./fields";

/**
 * After a refused save the form asks react-hook-form to focus the refused field (`setError(name, …, { shouldFocus:
 * true })`). This renders each adapter in a real form on a real DOM and checks that the focus lands on the element a
 * person would type in.
 */
type Values = { pin: string; role: string; outlets: string[]; price: number | null; open_price: boolean };
let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = "";
});

function mount(fields: (form: UseFormReturn<Values>) => ReactNode): UseFormReturn<Values> {
  let form!: UseFormReturn<Values>;
  function Form() {
    form = useForm<Values>({ defaultValues: { pin: "", role: "", outlets: [], price: null, open_price: false } });
    return <form>{fields(form)}</form>;
  }
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  act(() =>
    root!.render(
      <LocaleProvider settings={{ currency: "SGD", currencyExponent: 2, locale: "en-SG", timeZone: "Asia/Singapore" }}>
        <Form />
      </LocaleProvider>,
    ),
  );
  return form;
}

/** Compares by identity and reports markup: a failed comparison of DOM nodes themselves walks the whole page. */
const assertFocused = (el: Element | null) => {
  const show = (e: Element | null) => (e ? e.outerHTML.slice(0, 160) : String(e));
  assert.ok(el && document.activeElement === el, `the focus is on ${show(document.activeElement)}, not ${show(el)}`);
};

const refuse = (form: UseFormReturn<Values>, name: keyof Values) => act(() => form.setError(name, { type: "server", message: "Refused" }, { shouldFocus: true }));

test("a refused text field takes the focus in its input", () => {
  const form = mount((f) => <RhfTextField control={f.control} name="pin" label="PIN" />);
  refuse(form, "pin");
  assertFocused(document.querySelector('input[name="pin"]'));
});

test("a refused select takes the focus on its trigger, and its list stays closed", () => {
  const form = mount((f) => <RhfSelect control={f.control} name="role" label="Role" items={[{ id: "a", label: "Admin" }]} />);
  refuse(form, "role");
  const trigger = document.querySelector('button[aria-haspopup="listbox"]');
  assert.ok(trigger);
  assertFocused(trigger);
  assert.equal(trigger.getAttribute("aria-expanded"), "false");
  assert.equal(document.querySelector('[role="listbox"]'), null);
});

test("a refused checkbox group takes the focus on its first box", () => {
  const options = [
    { id: "a", label: "A" },
    { id: "b", label: "B" },
  ];
  const form = mount((f) => <RhfCheckboxGroup control={f.control} name="outlets" label="Outlets" options={options} />);
  refuse(form, "outlets");
  assertFocused(document.querySelector('input[name="outlets"][value="a"]'));
});

test("a refused price (the product sheet's MoneyField controller) takes the focus in its input", () => {
  const form = mount((f) => (
    <Controller
      control={f.control}
      name="price"
      render={({ field, fieldState }) => <MoneyField ref={field.ref} name={field.name} label="Base price" isRequired value={field.value} onChange={field.onChange} onBlur={field.onBlur} isInvalid={!!fieldState.error} errorMessage={fieldState.error?.message} />}
    />
  ));
  refuse(form, "price");
  assertFocused(document.querySelector('input[name="price"]'));
});

test("a refused switch takes the focus in its input", () => {
  const form = mount((f) => (
    <RhfSwitch control={f.control} name="open_price">
      Open price
    </RhfSwitch>
  ));
  refuse(form, "open_price");
  assertFocused(document.querySelector('input[name="open_price"]'));
});
