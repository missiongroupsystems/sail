import { button, choose, mount, options, press, settle, stubRegister, type } from "../../../../../test/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import { act, useState } from "react";
import { LocaleProvider } from "@sail/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { Brand, Category, MenuSectionInput, MenuSummary, Product } from "@/lib/api/types";
import type { Scope } from "@/lib/cookies";
import { merchantLocale } from "@/lib/locale";
import { SessionProvider, type Session } from "@/lib/session-context";
import { ScopeStateProvider } from "@/components/ScopeState";
import { MenusView } from "./MenusView";
import { pickerRows, ProductPicker } from "./AddProducts";

/** Many products into a section at once, and sections built from categories: both edit the draft, saved by Save. */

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

type Setup = { sections?: ReturnType<typeof sec>[] | typeof menu.sections; products?: Product[]; categories?: Category[]; productsFail?: { n: number } };
async function open(setup: Setup = {}) {
  const shown = { ...menu, sections: setup.sections ?? menu.sections };
  const list = setup.products ?? products;
  const sent = stubRegister((method, path, body) => {
    if (path === "/v1/prefs" || path.startsWith("/v1/merchant")) return { data: { settings: { ...settings, course_names: [] } } };
    if (path.startsWith("/v1/menus/m-1") && method === "GET") return { data: shown };
    if (path.startsWith("/v1/menus/m-1") && method === "PATCH") return { data: { ...shown, sections: (body as { sections: MenuSectionInput[] }).sections.map((s) => ({ ...s, default_course_no: null })) }, warnings: [] };
    if (path.startsWith("/v1/menus")) return { data: [summary], next_cursor: null };
    if (path.startsWith("/v1/products")) {
      if (setup.productsFail && setup.productsFail.n-- > 0) return new Response(JSON.stringify({ error: { code: "internal", message: "The products could not be loaded" } }), { status: 500, headers: { "content-type": "application/json" } });
      return { data: list, next_cursor: null, total: list.length };
    }
    if (path.startsWith("/v1/categories")) return { data: setup.categories ?? categories };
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
  await press(button("Save"));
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
  const { view, sent } = await open();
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
  await press(button("Cancel", dialog()!));
  await settle(20);
  const sections = await saved(sent);
  assert.deepEqual(itemsOf(sections, "coffee "), [["p-latte", 0], ["p-mocha", 1]]);
  assert.deepEqual(itemsOf(sections, "Snacks"), [["p-muffin", 0]]);
});

test("sections from categories: one per ticked category, an existing one gains only what it lacks, uncategorised counted", async () => {
  const { sent } = await open();
  await choose(button("More for this menu"), "Add sections from categories");
  await settle(20);
  assert.ok(dialog()?.textContent?.includes("Add sections from categories"));
  const counts = rows("Categories").map((li) => li.textContent);
  assert.deepEqual(counts, ["Coffee3 products", "Bakes1 product", "Tea1 product"], "Latte and Muffin are on the menu already: only what is not is placed");
  assert.ok(dialog()!.textContent!.includes("1 product has no active category and is skipped."));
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
  assert.deepEqual(itemsOf(sections, "Bakes"), [["p-scone", 0]], "Muffin stays in Snacks only");
  const bakes = sections.find((s) => s.name === "Bakes")!;
  assert.equal(bakes.parent_id, null);
  assert.equal(bakes.sort, 2);
  assert.match(bakes.id!, /^[0-9a-f-]{36}$/);
});

test("nothing is sent until Save", async () => {
  const { sent } = await open();
  await choose(button("More for this menu"), "Add sections from categories");
  await press(button("Add sections"));
  await addProductsTo("Snacks");
  await selectAll();
  await press(button("Add 7 products"));
  await settle(20);
  assert.deepEqual(sent.filter((s) => s.method !== "GET"), []);
  assert.ok(button("Save"));
});

test("the picker's search ignores case and accents and reads SKUs", () => {
  const list = [product("a", "Café au lait", null), product("b", "Tea", null, { sku: "TEA-01" }), product("c", "Bun", null)];
  assert.deepEqual(pickerRows(list, [], "cafe", null, "en-GB").map((p) => p.id), ["a"]);
  assert.deepEqual(pickerRows(list, [], "tea-0", null, "en-GB").map((p) => p.id), ["b"]);
  assert.deepEqual(pickerRows(list, ["c"], "", null, "en-GB").map((p) => p.id), ["a", "b"], "by name, without what is already in");
});

// --- Fix pass 1 ---

const sec = (id: string, name: string, items: string[], parent_id: string | null = null, sort = 0) => ({ id, name, parent_id, sort, default_course_no: null, items: items.map((product_id, i) => ({ product_id, sort: i })) });
const fromCategories = async () => {
  await choose(button("More for this menu"), "Add sections from categories");
  await settle(20);
};
const categoryRows = () => rows("Categories").map((li) => li.textContent);
const searchField = () => dialog()!.querySelector<HTMLInputElement>('input[aria-label="Search products"]')!;
const key = (k: string) =>
  act(async () => {
    searchField().dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
  });

test("sections from categories: a product in a sub-section of the same-named section is not added again", async () => {
  const { sent } = await open({ sections: [sec("s-coffee", "Coffee", []), sec("s-hot", "Hot", ["p-latte"], "s-coffee")] });
  await fromCategories();
  assert.deepEqual(categoryRows(), ["Coffee3 products", "Bakes2 products", "Tea1 product"], "Latte is on the menu, in Hot");
  await press(button("Add sections"));
  await settle(20);
  const sections = await saved(sent);
  assert.deepEqual(itemsOf(sections, "Coffee"), [["p-americano", 0], ["p-flat", 1], ["p-mocha", 2]]);
  assert.deepEqual(itemsOf(sections, "Hot"), [["p-latte", 0]]);
  assert.deepEqual(sections.map((s) => s.name), ["Coffee", "Hot", "Bakes", "Tea"]);
});

test("sections from categories: products already in a sub-section elsewhere make no new top-level section", async () => {
  const { sent } = await open({ sections: [sec("s-drinks", "Drinks", []), sec("s-sub", "Coffee", ["p-americano", "p-flat", "p-latte", "p-mocha"], "s-drinks"), sec("s-snacks", "Snacks", ["p-muffin", "p-scone", "p-tea"], null, 1)] });
  await fromCategories();
  assert.deepEqual(categoryRows(), [], "nothing is left to add");
  assert.ok(dialog()!.textContent!.includes("Every product with a category is already on this menu."));
  await press(button("Cancel", dialog()!));
  await settle(20);
  assert.deepEqual(sent.filter((s) => s.method !== "GET"), []);
});

test("sections from categories: categories of one name (nested, case, spacing, accents) make one row and one section", async () => {
  const cats = [
    category("c-drinks", "Drinks", 0),
    { ...category("c-cafe-1", "Café", 0), parent_id: "c-drinks" },
    category("c-cafe-2", "cafe", 1),
    category("c-cafe-3", "CAFÉ ", 2),
  ] as Category[];
  const list = [product("p-a", "Espresso", "c-cafe-1"), product("p-b", "Cortado", "c-cafe-2"), product("p-c", "Lungo", "c-cafe-3")];
  const { sent } = await open({ sections: [], products: list, categories: cats });
  await fromCategories();
  assert.deepEqual(categoryRows(), ["Café3 products"]);
  await press(button("Add sections"));
  await settle(20);
  const sections = await saved(sent);
  assert.deepEqual(sections.map((s) => s.name), ["Café"]);
  assert.deepEqual(itemsOf(sections, "Café"), [["p-b", 0], ["p-a", 1], ["p-c", 2]]);
});

test("sections from categories: an existing section matches across accents and doubled spaces", async () => {
  const cats = [category("c-cafe", "Café", 0), category("c-hot", "Hot drinks", 1)];
  const list = [product("p-a", "Espresso", "c-cafe"), product("p-b", "Cocoa", "c-hot")];
  const { sent } = await open({ sections: [sec("s-cafe", "Cafe", []), sec("s-hot", "Hot  Drinks", [], null, 1)], products: list, categories: cats });
  await fromCategories();
  await press(button("Add sections"));
  await settle(20);
  const sections = await saved(sent);
  assert.deepEqual(sections.map((s) => s.name), ["Cafe", "Hot  Drinks"], "no new sections");
  assert.deepEqual(itemsOf(sections, "Cafe"), [["p-a", 0]]);
  assert.deepEqual(itemsOf(sections, "Hot  Drinks"), [["p-b", 0]]);
});

test("sections from categories: categories are read fresh; an archived category's products are not said to have no category", async () => {
  const cats = [category("c-coffee", "Coffee", 0), category("c-new", "  Fresh \t  juices ", 1), { ...category("c-gone", "Winter", 2), archived: true }];
  const list = [product("p-latte", "Latte", "c-coffee"), product("p-juice", "Orange juice", "c-new"), product("p-mulled", "Mulled cider", "c-gone"), product("p-water", "Still water", null)];
  const { sent } = await open({ sections: [], products: list, categories: cats });
  await fromCategories();
  assert.deepEqual(categoryRows(), ["Coffee1 product", "Fresh juices1 product"], "a category made after the page loaded is offered, its name tidied");
  const text = dialog()!.textContent!;
  assert.ok(text.includes("2 products have no active category and are skipped."), text);
  assert.ok(!text.includes("no category"), "nothing claims the cider has no category");
  await press(button("Add sections"));
  await settle(20);
  const sections = await saved(sent);
  assert.deepEqual(sections.map((s) => s.name), ["Coffee", "Fresh juices"], "the new section's name is trimmed, its inner spaces made one");
});

test("a failed product load shows the error with Try again in both dialogs, not an empty list", async () => {
  await open({ productsFail: { n: 1 } });
  await addProductsTo("Snacks");
  assert.ok(dialog()!.querySelector('[role="alert"]')?.textContent?.includes("status 500"), dialog()!.textContent!);
  assert.ok(!dialog()!.textContent!.includes("No products yet."));
  await press(button("Cancel", dialog()!));
  await settle(20);
  await fromCategories();
  assert.ok(dialog()!.querySelector('[role="alert"]'));
  assert.ok(!dialog()!.textContent!.includes("already"), dialog()!.textContent!);
  await press(button("Try again", dialog()!));
  await settle(50);
  assert.equal(dialog()!.querySelector('[role="alert"]'), null);
  assert.deepEqual(categoryRows(), ["Coffee3 products", "Bakes1 product", "Tea1 product"]);
});

test("the arrow keys move a highlight the field announces and keeps in view; Enter adds that row", async () => {
  const scrolled: string[] = [];
  const was = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
    scrolled.push(this.id);
  };
  try {
    const { sent } = await open();
    await addProductsTo("Snacks");
    await type("Search products", "a");
    assert.deepEqual(rowNames("Products"), ["Americano", "Flat white", "Green tea", "Latte", "Mocha", "Still water"]);
    const field = searchField();
    const list = dialog()!.querySelector<HTMLElement>('ul[aria-label="Products"]')!;
    assert.equal(field.getAttribute("aria-controls"), list.id);
    await key("ArrowDown");
    await key("ArrowDown");
    await key("ArrowDown");
    const id = field.getAttribute("aria-activedescendant")!;
    const row = document.getElementById(id)!;
    assert.equal(row.querySelector('[class*="overflow-wrap"]')!.textContent, "Latte");
    assert.equal(row.getAttribute("aria-current"), "true");
    assert.equal(rows("Products").filter((li) => li.getAttribute("aria-current")).length, 1);
    assert.equal(scrolled.at(-1), id, "scrolled into view");
    await key("Enter");
    await settle(20);
    await press(button("Cancel", dialog()!));
    await settle(20);
    const sections = await saved(sent);
    assert.deepEqual(itemsOf(sections, "Snacks"), [["p-muffin", 0], ["p-latte", 1]]);
  } finally {
    HTMLElement.prototype.scrollIntoView = was;
  }
});

test("a category filter whose last product is added goes back to all categories", async () => {
  await open();
  await addProductsTo("Snacks");
  await choose(button("All categories", dialog()!), "Tea");
  await type("Search products", "gre");
  await key("Enter");
  await settle(20);
  assert.ok(button("All categories", dialog()!), "the filter reads All categories again");
  assert.deepEqual(rowNames("Products"), ["Americano", "Flat white", "Latte", "Mocha", "Scone", "Still water"]);
});

test("select all reflects only the rows shown; the button keeps the whole count", async () => {
  await open();
  await addProductsTo("Snacks");
  const all = () => dialog()!.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  await tick("Products", "Latte");
  await type("Search products", "lat");
  assert.deepEqual(rowNames("Products"), ["Flat white", "Latte"]);
  assert.equal(all().checked, false);
  assert.equal(all().indeterminate, true, "some shown are ticked");
  await tick("Products", "Flat white");
  assert.equal(all().checked, true);
  assert.equal(all().indeterminate, false);
  await type("Search products", "scone");
  assert.equal(all().checked, false, "Scone is shown and not ticked; the two ticked are hidden");
  assert.equal(all().indeterminate, false);
  assert.ok(button("Add 2 products"), "the button counts the hidden ticked ones");
});

test("the picker opened on a sub-section adds to that sub-section", async () => {
  const { sent } = await open({ sections: [sec("s-coffee", "Coffee", ["p-latte"]), sec("s-iced", "Iced", [], "s-coffee")] });
  await addProductsTo("Iced");
  assert.ok(dialog()!.textContent!.includes("Add products to Iced"));
  await tick("Products", "Mocha");
  await press(button("Add 1 product"));
  await settle(20);
  const sections = await saved(sent);
  assert.deepEqual(itemsOf(sections, "Iced"), [["p-mocha", 0]]);
  assert.deepEqual(itemsOf(sections, "Coffee"), [["p-latte", 0]]);
  assert.equal(sections.find((s) => s.name === "Iced")!.parent_id, "s-coffee");
});

/**
 * The test DOM runs no CSS, so a dialog would go at once. This gives every element a running fade-out, as the browser
 * does while the dialog's exit animation plays, until `end` finishes it.
 */
function fadeOut() {
  const proto = HTMLElement.prototype as unknown as { getAnimations?: () => unknown[] };
  const had = proto.getAnimations;
  let end = () => {};
  const finished = new Promise<void>((r) => (end = r));
  proto.getAnimations = () => [{ playState: "running", timeline: typeof DocumentTimeline === "undefined" ? null : document.timeline, finished }];
  return async () => {
    proto.getAnimations = had;
    end();
    await settle(20);
  };
}

test("closing keeps each dialog as it was until it is gone: the section's name, its rows and its button stay", async () => {
  await open();
  await addProductsTo("Snacks");
  await tick("Products", "Scone");
  let finish = fadeOut();
  await press(button("Cancel", dialog()!));
  const closing = dialog();
  assert.ok(closing, "the picker is still fading out");
  assert.equal(closing.querySelector("h2")?.textContent, "Add products to Snacks");
  assert.ok(!/already in this section|No products/.test(closing.textContent!), closing.textContent!);
  assert.ok(rowNames("Products").includes("Scone"));
  assert.ok(button("Add 1 product", closing));
  await finish();
  assert.equal(dialog(), null, "then it is gone");

  await fromCategories();
  finish = fadeOut();
  await press(button("Cancel", dialog()!));
  const closing2 = dialog();
  assert.ok(closing2, "sections from categories is still fading out");
  assert.ok(!closing2.textContent!.includes("already on this menu"), closing2.textContent!);
  assert.deepEqual(categoryRows(), ["Coffee3 products", "Bakes1 product", "Tea1 product"]);
  await finish();
  assert.equal(dialog(), null);
});

test("a product removed from the draft earlier in the session is offered again by the picker and by sections from categories", async () => {
  await open();
  await press(button("Remove Muffin from Snacks"));
  await settle(20);
  await addProductsTo("Snacks");
  assert.ok(rowNames("Products").includes("Muffin"), rowNames("Products").join(", "));
  await press(button("Cancel", dialog()!));
  await settle(20);
  await fromCategories();
  assert.deepEqual(categoryRows(), ["Coffee3 products", "Bakes2 products", "Tea1 product"], "Muffin counts again under Bakes");
});

// --- Fix pass 3: a closing dialog's held content is a picture, not controls ---

test("sections from categories: Add sections pressed twice, the second while it closes, adds each section once", async () => {
  const { sent } = await open();
  await fromCategories();
  const finish = fadeOut();
  await press(button("Add sections", dialog()!));
  assert.ok(dialog(), "still fading out");
  await press(button("Add sections", dialog()!));
  await finish();
  assert.equal(dialog(), null);
  const sections = await saved(sent);
  assert.deepEqual(sections.map((s) => s.name), ["coffee ", "Snacks", "Bakes", "Tea"], "Bakes and Tea once each");
  assert.deepEqual(itemsOf(sections, "coffee "), [["p-latte", 0], ["p-americano", 1], ["p-flat", 2], ["p-mocha", 3]]);
});

/** The picker alone, its calls to the menu counted: the menu itself would quietly drop a call after it closed. */
async function picker() {
  const calls: string[][] = [];
  let closes = 0;
  let reopen = () => {};
  function Host() {
    const [isOpen, setOpen] = useState(true);
    reopen = () => setOpen(true);
    return (
      <LocaleProvider settings={merchantLocale(settings)}>
        <ProductPicker
          isOpen={isOpen}
          onClose={() => {
            closes++;
            setOpen(false);
          }}
          sectionName="Snacks"
          candidates={products.filter((p) => p.kind === "product" && !p.archived && p.brand_id === null)}
          isPending={false}
          error={null}
          onRetry={() => {}}
          exclude={["p-muffin"]}
          elsewhere={new Map()}
          categories={categories}
          onAdd={(ids) => calls.push(ids)}
        />
      </LocaleProvider>
    );
  }
  const view = await mount(<Host />);
  await settle(20);
  return { calls, unmount: view.unmount, closes: () => closes, reopen: async () => (await act(async () => reopen()), await settle(20)) };
}

test("the picker: Add pressed twice, Enter on the search twice, and Enter twice on a highlighted row each add once and call nothing after", async () => {
  // The button, the second press while the picker closes.
  let p = await picker();
  await tick("Products", "Scone");
  let finish = fadeOut();
  await press(button("Add 1 product", dialog()!));
  await press(button("Add 1 product", dialog()!));
  assert.deepEqual(p.calls, [["p-scone"]]);
  assert.equal(p.closes(), 1);
  await finish();

  // Enter in an empty search confirms; the second Enter lands in the closing picker.
  await p.reopen();
  await tick("Products", "Latte");
  finish = fadeOut();
  await key("Enter");
  await key("Enter");
  assert.deepEqual(p.calls, [["p-scone"], ["p-latte"]]);
  assert.equal(p.closes(), 2);
  await finish();
  await p.unmount();

  // Enter on a highlighted row adds it at once; once close is asked for, Enter on the row still highlighted adds nothing.
  p = await picker();
  await type("Search products", "moc");
  await key("Enter");
  assert.deepEqual(p.calls, [["p-mocha"]]);
  await type("Search products", "lat");
  finish = fadeOut();
  await press(button("Cancel", dialog()!));
  await key("Enter");
  await key("Enter");
  await press(button("Cancel", dialog()!));
  await selectAll();
  for (let i = 0; i < 2; i++) await key("Escape");
  assert.deepEqual(p.calls, [["p-mocha"]], "nothing after close was asked for");
  assert.equal(p.closes(), 1, "Cancel, Enter, Cancel again and Escape twice close once");
  await finish();
  await p.unmount();

  // Two presses before the picker is drawn again: the second already finds close asked for, whatever the menu did.
  p = await picker();
  await tick("Products", "Scone");
  const add = button("Add 1 product", dialog()!);
  await act(async () => {
    add.click();
    add.click();
  });
  await settle(20);
  assert.deepEqual(p.calls, [["p-scone"]]);
  assert.equal(p.closes(), 1);
});

test("once close is asked for, the held rows, Select all, Cancel and Escape change nothing for the next open", async () => {
  await open();
  await addProductsTo("Snacks");
  let finish = fadeOut();
  await press(button("Cancel", dialog()!));
  await tick("Products", "Scone");
  await selectAll();
  await press(button("Cancel", dialog()!));
  for (let i = 0; i < 2; i++)
    await act(async () => {
      dialog()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
  await finish();
  assert.equal(dialog(), null);
  await addProductsTo("coffee ");
  assert.ok(dialog()!.textContent!.includes("Add products to coffee"));
  assert.ok(button("Add products", dialog()!).disabled || button("Add products", dialog()!).getAttribute("aria-disabled") === "true" || button("Add products", dialog()!).hasAttribute("data-disabled"), "nothing ticked");
  assert.equal(dialog()!.querySelectorAll('input[type="checkbox"]:checked').length, 0);
  await press(button("Cancel", dialog()!));
  await settle(20);

  await fromCategories();
  finish = fadeOut();
  await press(button("Cancel", dialog()!));
  await tick("Categories", "Bakes");
  await finish();
  await fromCategories();
  assert.equal(dialog()!.querySelectorAll('input[type="checkbox"]:not(:checked)').length, 0, "every category ticked again");
});

test("the picker's category filter: a parent takes in its sub-categories, and sub-categories read Parent › Child", async () => {
  const cats = [category("c-drinks", "Drinks", 0), { ...category("c-coffee", "Coffee", 0), parent_id: "c-drinks" }, { ...category("c-tea", "Tea", 1), parent_id: "c-drinks" }, category("c-bakes", "Bakes", 1)] as Category[];
  const list = [product("p-juice", "Juice", "c-drinks"), product("p-latte", "Latte", "c-coffee"), product("p-tea", "Green tea", "c-tea"), product("p-muffin", "Muffin", "c-bakes")];
  await open({ sections: [sec("s-all", "All", [])], products: list, categories: cats });
  await addProductsTo("All");
  await press(button("All categories", dialog()!));
  assert.deepEqual(
    options().map((o) => o.textContent),
    ["All categories", "Drinks", "Drinks › Coffee", "Drinks › Tea", "Bakes"],
  );
  await press(options().find((o) => o.textContent === "Drinks")!);
  await settle(20);
  assert.deepEqual(rowNames("Products"), ["Green tea", "Juice", "Latte"], "Drinks and both of its sub-categories");
  await choose(button("Drinks", dialog()!), "Drinks › Coffee");
  assert.deepEqual(rowNames("Products"), ["Latte"]);
});

test("an empty menu offers Start from categories beside Add section, and it opens the same dialog", async () => {
  await open({ sections: [] });
  assert.deepEqual(
    [...document.querySelectorAll("button")].map((b) => b.textContent?.trim()).filter((t) => t === "Add section" || t === "Start from categories"),
    ["Start from categories", "Add section"],
    "one Add section, in the empty state",
  );
  await press(button("Start from categories"));
  await settle(20);
  assert.ok(dialog()?.textContent?.includes("Add sections from categories"));
});
