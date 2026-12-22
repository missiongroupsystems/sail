import { button, choose, mount, press, settle, stubRegister, type } from "../../../../../test/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import { act } from "react";
import { LocaleProvider } from "@sail/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { Brand, Category, MenuSectionInput, MenuSummary, Product } from "@/lib/api/types";
import type { Scope } from "@/lib/cookies";
import { merchantLocale } from "@/lib/locale";
import { SessionProvider, type Session } from "@/lib/session-context";
import { ScopeStateProvider } from "@/components/ScopeState";
import { MenusView } from "./MenusView";
import { pickerRows } from "./AddProducts";

/** Many products into a section at once, and sections built from categories: both edit the draft, saved by Save menu order. */

const settings = { currency: "SGD", currency_exponent: 2, locale: "en-GB", timezone: "UTC" };
const brands = [{ id: "brand-a", name: "First" }] as unknown as Brand[];
const router = { refresh: () => {}, push: () => {}, replace: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} };
const product = (id: string, name: string, category_id: string | null, more: Partial<Product> = {}) =>
  ({ id, brand_id: null, kind: "product", name, kitchen_name: null, sku: null, description: null, price: 400, prices_by_order_type: {}, category_id, tags: [], has_deposit: false, tax_class_id: null, open_price: false, modifier_group_ids: [], default_course_no: null, legacy_id: null, archived: false, updated_at: "2026-11-01T00:00:00.000Z", ...more }) as Product;
const products = [
  product("p-latte", "Latte", "c-coffee"),
  product("p-mocha", "Mocha", "c-coffee"),
  product("p-flat", "Flat white", "c-coffee"),
  product("p-americano", "Americano", "c-coffee"),
  product("p-muffin", "Muffin", "c-bakes"),
  product("p-scone", "Scone", "c-bakes"),
  product("p-tea", "Green tea", "c-tea"),
  product("p-water", "Still water", null),
  // Never offered: another brand's, archived, a component.
  product("p-other", "Other brand tart", "c-bakes", { brand_id: "brand-b" }),
  product("p-old", "Old roll", "c-bakes", { archived: true }),
  product("p-syrup", "Syrup shot", "c-coffee", { kind: "component" }),
];
const category = (id: string, name: string, sort: number) => ({ id, name, parent_id: null, sort, legacy_id: null, archived: false }) as Category;
const categories = [category("c-coffee", "Coffee", 0), category("c-bakes", "Bakes", 1), category("c-tea", "Tea", 2)];
const summary = { id: "m-1", brand_id: "brand-a", name: "All day", archived: false } as unknown as MenuSummary;
const menu = {
  ...summary,
  sections: [
    { id: "s-coffee", name: "coffee ", parent_id: null, sort: 0, default_course_no: null, items: [{ product_id: "p-latte", sort: 0 }] },
    { id: "s-snacks", name: "Snacks", parent_id: null, sort: 1, default_course_no: null, items: [{ product_id: "p-muffin", sort: 0 }] },
  ],
};

async function open() {
  const sent = stubRegister((method, path, body) => {
    if (path === "/v1/prefs" || path.startsWith("/v1/merchant")) return { data: { settings: { ...settings, course_names: [] } } };
    if (path.startsWith("/v1/menus/m-1") && method === "GET") return { data: menu };
    if (path.startsWith("/v1/menus/m-1") && method === "PATCH") return { data: { ...menu, sections: (body as { sections: MenuSectionInput[] }).sections.map((s) => ({ ...s, default_course_no: null })) }, warnings: [] };
    if (path.startsWith("/v1/menus")) return { data: [summary], next_cursor: null };
    if (path.startsWith("/v1/products")) return { data: products, next_cursor: null, total: products.length };
    if (method === "GET") return { data: [], next_cursor: null };
    return undefined;
  });
  const rendered: Scope = { brandId: "brand-a", outletId: null };
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const session = { me: { role: "admin" }, merchant: { settings }, scope: rendered, brands } as unknown as Session;
  const view = await mount(
    <AppRouterContext.Provider value={router as never}>
      <QueryClientProvider client={qc}>
        <SessionProvider value={session}>
          <LocaleProvider settings={merchantLocale(settings)}>
            <ScopeStateProvider scope={rendered} chosenAt={0} followed={false}>
              <MenusView initialMenus={[summary]} brands={brands} categories={categories} scope={rendered} />
            </ScopeStateProvider>
          </LocaleProvider>
        </SessionProvider>
      </QueryClientProvider>
    </AppRouterContext.Provider>,
  );
  await settle(50);
  return { view, sent };
}

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
/** The rows of the open dialog's list, by name as shown. */
const rows = (list: string) => [...dialog()!.querySelectorAll<HTMLElement>(`ul[aria-label="${list}"] > li`)];
const rowNames = (list: string) => rows(list).map((li) => li.querySelector('[class*="overflow-wrap"]')!.textContent);
const tick = async (list: string, name: string) => {
  const li = rows(list).find((r) => r.querySelector('[class*="overflow-wrap"]')!.textContent === name);
  if (!li) throw new Error(`No row ${name}: ${rowNames(list).join(", ")}`);
  await press(li.querySelector<HTMLInputElement>('input[type="checkbox"]')!);
};
const selectAll = () => press(dialog()!.querySelector<HTMLInputElement>('input[type="checkbox"]')!);
/** "+ Products" on the section shown with this name. */
const addProductsTo = async (section: string) => {
  const block = [...document.querySelectorAll("h3")].find((h) => h.textContent === section)!.parentElement!;
  await press(button("Products", block));
  await settle(20);
};
const saved = async (sent: ReturnType<typeof stubRegister>) => {
  await press(button("Save menu order"));
  await settle(50);
  const patches = sent.filter((s) => s.method === "PATCH" && s.path === "/v1/menus/m-1");
  assert.equal(patches.length, 1, "one save");
  return (patches[0]!.body as { sections: MenuSectionInput[] }).sections;
};
const itemsOf = (sections: MenuSectionInput[], name: string) => sections.find((s) => s.name === name)?.items?.map((i) => [i.product_id, i.sort]);

test("the picker adds exactly the three ticked products, in the order shown, once; products in the section are not offered", async () => {
  const { sent } = await open();
  await addProductsTo("Snacks");
  assert.ok(dialog(), "the picker opened");
  assert.deepEqual(rowNames("Products"), ["Americano", "Flat white", "Green tea", "Latte", "Mocha", "Scone", "Still water"], "brand's own, not archived, not components, not Muffin which is already in");
  await tick("Products", "Scone");
  await tick("Products", "Americano");
  await tick("Products", "Green tea");
  await press(button("Add 3 products"));
  await settle(20);
  assert.equal(dialog(), null, "the picker closed");

  const sections = await saved(sent);
  assert.deepEqual(itemsOf(sections, "Snacks"), [["p-muffin", 0], ["p-americano", 1], ["p-tea", 2], ["p-scone", 3]]);
  assert.deepEqual(itemsOf(sections, "coffee "), [["p-latte", 0]], "the other section is untouched");
  assert.deepEqual(sections.map((s) => [s.id, s.parent_id, s.sort]), [["s-coffee", null, 0], ["s-snacks", null, 1]]);
});

test("select all ticks only the rows the search and the category show", async () => {
  const { sent } = await open();
  await addProductsTo("Snacks");
  await type("Search products", "lat");
  assert.deepEqual(rowNames("Products"), ["Flat white", "Latte"]);
  await selectAll();
  assert.ok(button("Add 2 products"));
  await type("Search products", "");
  await choose(button("All categories", dialog()!), "Bakes");
  assert.deepEqual(rowNames("Products"), ["Scone"], "Bakes: Muffin is already in, the tart is another brand's, the roll archived");
  await selectAll();
  await press(button("Add 3 products"));
  await settle(20);

  const sections = await saved(sent);
  assert.deepEqual(itemsOf(sections, "Snacks"), [["p-muffin", 0], ["p-flat", 1], ["p-latte", 2], ["p-scone", 3]], "the rows not shown were not ticked");
});

test("a name typed and Enter adds that product at once, and the search clears for the next", async () => {
  const { view } = await open();
  await addProductsTo("coffee ");
  await type("Search products", "moc");
  const input = dialog()!.querySelector<HTMLInputElement>('input[aria-label="Search products"]')!;
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  });
  await settle(20);
  assert.equal(input.value, "");
  assert.ok(!rowNames("Products").includes("Mocha"), "no longer offered: it is in the section");
  assert.ok(view.container.textContent?.includes("Mocha"), "already in the section behind the picker");
  assert.ok(button("Save menu order"));
});

test("sections from categories: one per ticked category, an existing one gains only what it lacks, uncategorised counted", async () => {
  const { sent } = await open();
  await choose(button("More for this menu"), "Add sections from categories");
  await settle(20);
  assert.ok(dialog()?.textContent?.includes("Add sections from categories"));
  const counts = rows("Categories").map((li) => li.textContent);
  assert.deepEqual(counts, ["Coffee3", "Bakes2", "Tea1"], "Coffee lacks Americano, Flat white and Mocha; Latte is in already");
  assert.ok(dialog()!.textContent!.includes("1 product has no category and is skipped."));
  await tick("Categories", "Tea");
  await press(button("Add sections"));
  await settle(20);
  assert.equal(dialog(), null);

  const sections = await saved(sent);
  assert.deepEqual(
    sections.map((s) => s.name),
    ["coffee ", "Snacks", "Bakes"],
    "no second Coffee, no Tea",
  );
  assert.deepEqual(itemsOf(sections, "coffee "), [["p-latte", 0], ["p-americano", 1], ["p-flat", 2], ["p-mocha", 3]]);
  assert.deepEqual(itemsOf(sections, "Snacks"), [["p-muffin", 0]], "untouched");
  assert.deepEqual(itemsOf(sections, "Bakes"), [["p-muffin", 0], ["p-scone", 1]], "in name order");
  const bakes = sections.find((s) => s.name === "Bakes")!;
  assert.equal(bakes.parent_id, null);
  assert.equal(bakes.sort, 2);
  assert.match(bakes.id!, /^[0-9a-f-]{36}$/);
});

test("nothing is sent until Save menu order", async () => {
  const { sent } = await open();
  await choose(button("More for this menu"), "Add sections from categories");
  await press(button("Add sections"));
  await addProductsTo("Snacks");
  await selectAll();
  await press(button("Add 7 products"));
  await settle(20);
  assert.deepEqual(sent.filter((s) => s.method !== "GET"), []);
  assert.ok(button("Save menu order"));
});

test("the picker's search ignores case and accents and reads SKUs", () => {
  const list = [product("a", "Café au lait", null), product("b", "Tea", null, { sku: "TEA-01" }), product("c", "Bun", null)];
  assert.deepEqual(pickerRows(list, [], "cafe", null, "en-GB").map((p) => p.id), ["a"]);
  assert.deepEqual(pickerRows(list, [], "tea-0", null, "en-GB").map((p) => p.id), ["b"]);
  assert.deepEqual(pickerRows(list, ["c"], "", null, "en-GB").map((p) => p.id), ["a", "b"], "by name, without what is already in");
});
