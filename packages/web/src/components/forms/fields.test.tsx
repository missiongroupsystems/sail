import assert from "node:assert/strict";
import { test } from "node:test";
import { Checkbox } from "@sail/ui";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import type { ControllerRenderProps, FieldValues } from "react-hook-form";
import { RhfCheckboxGroup, RhfSelect, RhfTextField } from "./fields";

/**
 * After a refused save the form asks react-hook-form to focus the refused field, which it does through `field.ref`.
 * Each adapter must hand that ref to the ui field (which gives it to its focusable element); this renders the
 * Controller's own render function with a known ref and reads where it went.
 */
type Rendered = ReactElement<{ ref?: unknown; children?: ReactNode; inputRef?: unknown }>;
const ref = () => {};
const field = { name: "f", value: undefined, onChange: () => {}, onBlur: () => {}, disabled: false, ref } as unknown as ControllerRenderProps<FieldValues, string>;
const fieldState = { invalid: true, isTouched: false, isDirty: false, isValidating: false, error: { type: "server", message: "Refused" } };

function rendered(adapter: ReactElement): Rendered {
  const controller = (adapter.type as (p: unknown) => ReactElement<{ render: (a: unknown) => Rendered }>)(adapter.props);
  return controller.props.render({ field, fieldState, formState: {} });
}
const control = {} as never;

test("a text field gets the form's ref, so a refused field takes the focus", () => {
  assert.equal(rendered(<RhfTextField control={control} name="pin" label="PIN" />).props.ref, ref);
});

test("a select gets the form's ref", () => {
  assert.equal(rendered(<RhfSelect control={control} name="role" label="Role" items={[]} />).props.ref, ref);
});

test("a checkbox group hands the form's ref to its first box", () => {
  const options = [
    { id: "a", label: "A" },
    { id: "b", label: "B" },
  ];
  const boxes = ([] as ReactNode[]).concat(rendered(<RhfCheckboxGroup control={control} name="outlets" label="Outlets" options={options} />).props.children).flat();
  const refs = boxes.filter((b): b is Rendered => isValidElement(b) && b.type === Checkbox).map((b) => b.props.inputRef);
  assert.deepEqual(refs, [ref, undefined]);
});
