import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Button, Input, TextArea } from "react-aria-components";
import { describe, expect, it } from "vitest";
import { MoneyField } from "../backoffice/MoneyField";
import { LocaleProvider } from "../lib/locale";
import { Select } from "./Select";
import { TextField } from "./TextField";

/**
 * A form moves the focus to a refused field through the ref it gives the field. The server renderer never attaches a
 * ref, so this renders the field's own tree inside a probe (its hooks run there) and finds the element the ref went to.
 */
function refHolder(field: () => ReactNode, type: unknown): unknown {
  let found: unknown = "not found";
  const walk = (node: ReactNode) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!isValidElement(node)) return;
    const el = node as ReactElement<{ ref?: unknown; children?: ReactNode }>;
    if (el.type === type) found = el.props.ref;
    walk(el.props.children);
  };
  const Probe = () => {
    walk(field());
    return null;
  };
  renderToStaticMarkup(
    <LocaleProvider settings={{ currency: "SGD", currencyExponent: 2, locale: "en-SG", timeZone: "Asia/Singapore" }}>
      <Probe />
    </LocaleProvider>,
  );
  return found;
}

describe("a field's ref reaches the element that takes the focus", () => {
  const ref = () => {};
  it("TextField gives it to its input, and to its textarea when multiline", () => {
    expect(refHolder(() => TextField({ label: "PIN", ref }), Input)).toBe(ref);
    expect(refHolder(() => TextField({ label: "Note", multiline: true, ref }), TextArea)).toBe(ref);
  });
  it("Select gives it to its trigger button", () => {
    expect(refHolder(() => Select({ label: "Role", items: [], selectedKey: null, onSelectionChange: () => {}, ref }), Button)).toBe(ref);
  });
  it("MoneyField gives it to its input", () => {
    expect(refHolder(() => MoneyField({ label: "Price", value: null, onChange: () => {}, ref }), Input)).toBe(ref);
  });
});
