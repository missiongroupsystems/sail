import assert from "node:assert/strict";
import { test } from "node:test";
import type { CompiledMenu, CompiledProduct, Layout, LayoutPage, ProductTile } from "../api/types";
import { canRemove, canReprice, colourPage, duplicateTile, editAccess, moveTile, positionOf, removeTile, updateTile } from "./button-edit";
import { layoutFromMenu, reconcileLayout, searchMenu, tileIndex } from "./menu";

const product = (id: string, name: string, more: Partial<CompiledProduct> = {}) => ({ id, name, sku: null, kitchen_name: null, sold_out: false, ...more }) as CompiledProduct;
type Section = { id: string; name: string; parent_id?: string | null; items: string[] };
const menuOf = (products: CompiledProduct[], sections: Section[]) =>
  ({
    menu: { id: "m", name: "All day", sections: sections.map((s, sort) => ({ id: s.id, name: s.name, parent_id: s.parent_id ?? null, sort, available_now: true, items: s.items.map((product_id, i) => ({ product_id, sort: i })) })) },
    products: Object.fromEntries(products.map((p) => [p.id, p])),
    brand: { id: "b" },
  }) as unknown as CompiledMenu;

const products = [product("laksa", "Laksa"), product("mee", "Mee goreng"), product("kopi", "Kopi"), product("teh", "Teh")];
const sections: Section[] = [
  { id: "mains", name: "Mains", items: ["laksa", "mee"] },
  { id: "drinks", name: "Drinks", items: [] },
  { id: "hot", name: "Hot", parent_id: "drinks", items: ["kopi", "teh"] },
];
const ids = (l: Layout | LayoutPage[]) => (Array.isArray(l) ? l : l.pages).map((p) => `${p.id}: ${p.tiles.map((t) => (t.kind === "folder" ? `[${t.id} ${t.tiles.map((x) => x.product_id).join(" ")}]` : t.product_id)).join(" ")}`);

/** The station's buttons as a manager left them: mains reordered and coloured, kopi duplicated onto Mains. */
function edited(): Layout {
  const base = layoutFromMenu(menuOf(products, sections));
  let pages = moveTile(base.pages, "p:mee", 0);
  pages = colourPage(pages, "mains", "brick");
  pages = duplicateTile(pages, "p:kopi", "mains", "copy-kopi");
  return { ...base, id: "saved", version: 3, pages };
}

test("a Manager edits directly; a lower role needs a Manager's PIN; a price stays with an Admin", () => {
  assert.equal(editAccess("manager"), "direct");
  assert.equal(editAccess("finance"), "direct");
  assert.equal(editAccess("admin"), "direct");
  assert.equal(editAccess("cashier"), "approval");
  assert.equal(editAccess("server"), "approval");
  assert.equal(canReprice("manager"), false);
  assert.equal(canReprice("admin"), true);
});

test("a colour is one of the 12 curated colours, for one button or a whole section", () => {
  const pages = layoutFromMenu(menuOf(products, sections)).pages;
  assert.equal(updateTile(pages, "p:laksa", { color: "#ff00ff" }), pages);
  assert.equal(updateTile(pages, "p:laksa", { color: "neon" }), pages);
  assert.equal((updateTile(pages, "p:laksa", { color: "teal" })[0]!.tiles[0] as ProductTile).color, "teal");
  assert.equal(colourPage(pages, "drinks", "neon"), pages);
  const drinks = colourPage(pages, "drinks", "sky").find((p) => p.id === "drinks")!;
  const folder = drinks.tiles[0]!;
  assert.equal(folder.color, "sky");
  assert.deepEqual(folder.kind === "folder" ? folder.tiles.map((t) => t.color) : [], ["sky", "sky"]);
});

test("a rename changes the button's label only, never to nothing", () => {
  const pages = layoutFromMenu(menuOf(products, sections)).pages;
  const renamed = updateTile(pages, "p:laksa", { label: "  Big bowl " });
  const t = renamed[0]!.tiles[0] as ProductTile;
  assert.deepEqual([t.label, t.product_id], ["Big bowl", "laksa"]);
  assert.equal(updateTile(pages, "p:laksa", { label: "   " }), pages);
});

test("a duplicate is a second button for the same product, and only a duplicate can be taken off", () => {
  const pages = edited().pages;
  const kopis = pages.flatMap((p) => p.tiles.flatMap((t) => (t.kind === "folder" ? t.tiles : [t]))).filter((t) => t.kind === "product" && t.product_id === "kopi");
  assert.deepEqual(kopis.map((t) => t.id).sort(), ["copy-kopi", "p:kopi"]);
  assert.equal(canRemove(pages, "p:laksa"), false);
  assert.equal(removeTile(pages, "p:laksa"), pages);
  assert.equal(canRemove(pages, "copy-kopi"), true);
  assert.deepEqual(ids(removeTile(pages, "copy-kopi")), ["mains: mee laksa", "drinks: [hot kopi teh]"]);
});

test("moving earlier and later stays within the button's own page or folder", () => {
  const pages = layoutFromMenu(menuOf(products, sections)).pages;
  assert.deepEqual(ids(moveTile(pages, "p:teh", 0)), ["mains: laksa mee", "drinks: [hot teh kopi]"]);
  assert.deepEqual(ids(moveTile(pages, "p:laksa", 99)), ["mains: mee laksa", "drinks: [hot kopi teh]"]);
  assert.deepEqual(positionOf(pages, "p:teh"), { index: 1, count: 2 });
});

test("saved buttons are kept, and a product added to the menu later still gets a button", () => {
  const later = menuOf([...products, product("tea2", "Iced tea"), product("satay", "Satay")], [
    { id: "mains", name: "Mains", items: ["laksa", "mee"] },
    { id: "drinks", name: "Drinks", items: [] },
    { id: "hot", name: "Hot", parent_id: "drinks", items: ["kopi", "teh", "tea2"] },
    { id: "sides", name: "Sides", items: ["satay"] },
  ]);
  const r = reconcileLayout(edited(), later);
  assert.deepEqual(ids(r), ["mains: mee laksa kopi", "drinks: [hot kopi teh tea2]", "sides: satay"]);
  // The edits stand: the colour, the order, the duplicate.
  assert.deepEqual(r.pages[0]!.tiles.map((t) => t.color), ["brick", "brick", "stone"]);
  assert.equal(r.version, 3);
});

test("an archived or removed product's buttons go; a sold-out one stays, marked by the menu as now", () => {
  const archived = menuOf([product("laksa", "Laksa"), product("mee", "Mee goreng", { sold_out: true }), product("teh", "Teh")], [
    { id: "mains", name: "Mains", items: ["laksa", "mee"] },
    { id: "drinks", name: "Drinks", items: [] },
    { id: "hot", name: "Hot", parent_id: "drinks", items: ["kopi", "teh"] },
  ]);
  assert.deepEqual(ids(reconcileLayout(edited(), archived)), ["mains: mee laksa", "drinks: [hot teh]"]);
  const removed = menuOf(products, [{ id: "mains", name: "Mains", items: ["laksa"] }]);
  assert.deepEqual(ids(reconcileLayout(edited(), removed)), ["mains: laksa", "drinks: [hot ]"]);
});

test("without saved buttons the menu's own buttons are unchanged by the reconcile", () => {
  const menu = menuOf(products, sections);
  const own = layoutFromMenu(menu);
  assert.deepEqual(reconcileLayout(own, menu), own);
});

test("search still searches the menu, and a result wears its button's colour", () => {
  const menu = menuOf(products, sections);
  const r = reconcileLayout(edited(), menu);
  assert.deepEqual(searchMenu(menu, "lak").map((p) => p.name), ["Laksa"]);
  assert.equal(tileIndex(r).get("laksa")?.color, "brick");
  // A renamed button does not rename the product the search finds.
  const renamed = { ...r, pages: updateTile(r.pages, "p:laksa", { label: "Big bowl" }) };
  assert.deepEqual(searchMenu(menu, "big"), []);
  assert.equal(tileIndex(renamed).get("laksa")?.color, "brick");
});
