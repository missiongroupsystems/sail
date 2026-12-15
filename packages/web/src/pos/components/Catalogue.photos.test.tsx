import assert from "node:assert/strict";
import { test } from "node:test";
import { LocaleProvider } from "@sail/ui";
import { renderToStaticMarkup } from "react-dom/server";
import type { CompiledMenu, CompiledProduct, Layout, OrderSnapshot } from "../api/types";
import type { PosContextValue } from "./PosContext";
import { PosProvider } from "./PosContext";
import { Catalogue, tilePhoto } from "./Catalogue";

/** Photos on the POS buttons are the station's choice: off draws nothing new; on, a photo or the quiet placeholder. */

const product = (id: string, name: string, extra: Partial<CompiledProduct> = {}): CompiledProduct => ({
  id, name, kitchen_name: null, sku: null, description: null, price: 1250, prices_by_order_type: {}, category_id: null, parent_category_id: null, tags: [], allergens: [], has_deposit: false, tax_class_id: "t",
  open_price: false, modifier_groups: [], available_now: true, unavailable_reason: null, sold_out: false, sold_out_until: null, cap_remaining: null, image: null, ...extra,
});
const products: Record<string, CompiledProduct> = {
  soup: product("soup", "Soup", { image: { url: "/v1/products/soup/image/abc123", width: 800, height: 600 } }),
  bread: product("bread", "Bread", { cap_remaining: 3 }),
  cake: product("cake", "Cake of the day with a long name that wraps", { sold_out: true, available_now: false, unavailable_reason: "Sold out" }),
  pasta: product("pasta", "Pasta", { modifier_groups: ["sauce"] }),
  wine: product("wine", "Wine"),
};
const menu = {
  menu: { id: "m", name: "Menu", sections: [{ id: "all", name: "All", parent_id: null, sort: 0, available_now: true, items: Object.keys(products).map((product_id, sort) => ({ product_id, sort })) }] },
  products,
  modifier_groups: { sauce: { id: "sauce", name: "Sauce", min_select: 1, max_select: 1, max_per_modifier: 1, options: [{ product_id: "x", name: "Red", price: 0, child_group_id: null, is_default: false, sort: 0 }] } },
} as unknown as CompiledMenu;
const tile = (id: string) => ({ id: `p:${id}`, kind: "product" as const, product_id: id, label: products[id]!.name, color: "teal", access_level: id === "wine" ? ("manager" as const) : ("everyone" as const) });
const layout = (show_photos?: boolean): Layout => ({
  id: "l", brand_id: "b", name: "Bar", version: 3, ...(show_photos === undefined ? {} : { show_photos }),
  pages: [{ id: "all", name: "All", tiles: [...Object.keys(products).map(tile), { id: "f", kind: "folder", label: "Drinks", color: "sky", access_level: "everyone", tiles: [] }] }],
});
const order = { id: "o", order_type: "takeaway", lines: [{ id: "l1", product_id: "soup", quantity: 2, status: "open" }] } as unknown as OrderSnapshot;

function render(l: Layout): string {
  const pos = { station: { id: "s" }, staff: { role: "cashier" }, menu, layout: l, offline: false } as unknown as PosContextValue;
  return renderToStaticMarkup(
    <LocaleProvider settings={{ currency: "USD", currencyExponent: 2, locale: "en-US", timeZone: "UTC" }}>
      <PosProvider value={pos}>
        <Catalogue order={order} actions={{} as never} activeSeat={null} />
      </PosProvider>
    </LocaleProvider>,
  );
}
const buttons = (html: string) => html.match(/<button[\s\S]*?<\/button>/g)!.filter((b) => /aria-label="(Soup|Bread|Cake|Pasta|Wine|Drinks)/.test(b));
const button = (html: string, name: string) => buttons(html).find((b) => b.includes(`aria-label="${name}`))!;

test("photos off (the default, and a layout saved before the switch): the same markup as a layout with no flag at all", () => {
  // A layout with no show_photos (an older register, or one saved before the switch) draws what main draws; set to off
  // it draws exactly that. The e2e spec compares the pixels of a button before and after a round trip through on.
  const noFlag = render(layout());
  assert.equal(render(layout(false)), noFlag);
});

test("photos off: every button 96px tall, with no photo, no placeholder and no band", () => {
  const html = render(layout(false));
  assert.doesNotMatch(html, /<img|data-photo-placeholder|data-folder-band|h-\[140px\]|pt-\[56px\]|mt-\[56px\]/);
  assert.equal(buttons(html).length, 6);
  for (const b of buttons(html)) assert.match(b, / h-24 /);
  for (const b of buttons(html)) assert.match(b, /px-3 pt-3 pb-2\.5/);
});

test("photos on: a product's photo, sized for the tile and lazy, from the register; the placeholder for one without; a folder glyph on a folder", () => {
  const html = render(layout(true));
  const soup = button(html, "Soup");
  assert.match(soup, /<img[^>]*src="http:\/\/localhost:8080\/v1\/products\/soup\/image\/abc123"[^>]*width="56" height="56" loading="lazy" decoding="async"[^>]*h-\[56px\] w-full/);
  // The placeholder's glyph is the light tile glyph, not the tertiary ink the back office and guest lists use.
  for (const name of ["Bread", "Cake", "Pasta", "Wine"]) assert.match(button(html, name), /data-photo-placeholder="true" class="[^"]*bg-surface-2 text-tile-glyph [^"]*h-\[56px\]/, name);
  const drinks = button(html, "Drinks");
  assert.doesNotMatch(drinks, /<img|data-photo-placeholder/);
  assert.match(drinks, /data-folder-band="true" class="[^"]*h-\[56px\][^"]*bg-surface-2 text-tile-glyph"><svg[^>]*lucide-folder/);
  // One height for every tile in the grid, the folder's too, with the text block straight under the band.
  for (const b of buttons(html)) assert.match(b, /h-\[140px\][^"]* pt-\[56px\]"/);
  for (const b of buttons(html)) assert.match(b, /px-3 pt-2 pb-2/);
  assert.equal(buttons(html).length, 6);
});

test("photos on: the count, price, colour dot, needs-a-choice mark, '3 left', sold out and approval all stay", () => {
  const html = render(layout(true));
  const soup = button(html, "Soup");
  assert.match(soup, /aria-label="Soup, \$12\.50, 2 on the order"/);
  assert.match(soup, /mt-\[56px\]">2<\/span>/);
  assert.match(soup, /size-2 shrink-0 rounded-full/);
  assert.match(button(html, "Bread"), /· 3 left/);
  const cake = button(html, "Cake");
  assert.match(cake, />Sold out</);
  assert.match(cake, /line-clamp-2/);
  assert.match(cake, /opacity-50/);
  assert.match(button(html, "Pasta"), /lucide-ellipsis/);
  assert.match(button(html, "Wine"), /needs Manager approval/);
  assert.match(button(html, "Wine"), />Manager</);
});

test("a button's photo: the small copy's address on the register when the photo has one", () => {
  const small = product("soup", "Soup", { image: { url: "/v1/products/soup/image/abc123", width: 800, height: 600, small_url: "/v1/products/soup/image/def456" } });
  assert.equal(tilePhoto(small), "http://localhost:8080/v1/products/soup/image/def456");
  const pos = { station: { id: "s" }, staff: { role: "cashier" }, menu: { ...menu, products: { ...products, soup: small } }, layout: layout(true), offline: false } as unknown as PosContextValue;
  const html = renderToStaticMarkup(
    <LocaleProvider settings={{ currency: "USD", currencyExponent: 2, locale: "en-US", timeZone: "UTC" }}>
      <PosProvider value={pos}>
        <Catalogue order={order} actions={{} as never} activeSeat={null} />
      </PosProvider>
    </LocaleProvider>,
  );
  assert.match(button(html, "Soup"), /<img[^>]*src="http:\/\/localhost:8080\/v1\/products\/soup\/image\/def456"/);
});

test("a button's photo without a small copy (saved before small copies, or by a client that sent none): the photo itself, else null for the placeholder", () => {
  assert.equal(tilePhoto(products.soup), "http://localhost:8080/v1/products/soup/image/abc123");
  assert.equal(tilePhoto(product("soup", "Soup", { image: { url: "/v1/products/soup/image/abc123", width: 800, height: 600, small_url: null } })), "http://localhost:8080/v1/products/soup/image/abc123");
  assert.equal(tilePhoto(products.bread), null);
  assert.equal(tilePhoto(undefined), null);
});
