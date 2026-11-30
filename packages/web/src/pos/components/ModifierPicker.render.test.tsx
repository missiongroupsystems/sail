import assert from "node:assert/strict";
import { test } from "node:test";
import { LocaleProvider } from "@sail/ui";
import { renderToStaticMarkup } from "react-dom/server";
import type { CompiledMenu, CompiledProduct } from "../api/types";
import { ModifierPicker, type Selection } from "./ModifierPicker";

// A box of four: four flavours in all, each up to three times.
const option = (id: string, name: string) => ({ product_id: id, name, price: 0, child_group_id: null, is_default: false, sort: 0 });
const menu = { modifier_groups: { g: { id: "g", name: "Flavours", min_select: 4, max_select: 4, max_per_modifier: 3, options: [option("ondeh", "Ondeh ondeh"), option("pandan", "Pandan")] } } } as unknown as CompiledMenu;
const box = { id: "box", name: "Kueh box of four", modifier_groups: ["g"] } as unknown as CompiledProduct;

const render = (selection: Selection) =>
  renderToStaticMarkup(
    <LocaleProvider settings={{ currency: "SGD", currencyExponent: 2, locale: "en-SG", timeZone: "Asia/Singapore" }}>
      <ModifierPicker menu={menu} product={box} selection={selection} onChange={() => undefined} />
    </LocaleProvider>,
  );
const key = (html: string, name: string) => html.match(new RegExp(`<button[^>]*aria-label="${name}"[^>]*>`))?.[0] ?? "";

test("a − or + at its limit stays focusable (aria-disabled, not disabled), so focus stays in the row", () => {
  const html = render({ g: [{ id: "ondeh", quantity: 3 }] });
  // Three is the most of one flavour.
  assert.match(key(html, "One more Ondeh ondeh"), /aria-disabled="true"/);
  assert.doesNotMatch(key(html, "One more Ondeh ondeh"), / disabled=""/);
  // Nothing of Pandan yet: − is at its limit too.
  assert.match(key(html, "One fewer Pandan"), /aria-disabled="true"/);
  assert.doesNotMatch(key(html, "One fewer Pandan"), / disabled=""/);
  // Keys with room are plain.
  assert.doesNotMatch(key(html, "One more Pandan"), / aria-disabled="/);
});

test("the count is announced as its value: the output has no label over it", () => {
  const html = render({ g: [{ id: "ondeh", quantity: 2 }] });
  assert.match(html, /<output aria-live="polite" class="[^"]*">2<\/output>/);
});
