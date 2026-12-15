import assert from "node:assert/strict";
import { test } from "node:test";
import type { CompiledMenu, CompiledProduct, Layout, LayoutPage, ProductTile } from "../api/types";
import { canRemove, canReprice, colourPage, duplicateTile, editAccess, editorDraft, moveTile, moveTo, positionOf, reloadStationButtons, removeTile, resetTile, shownTiles, updateTile } from "./button-edit";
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
  let pages = moveTile(base.pages, "p:mains:mee", 0);
  pages = colourPage(pages, "mains", "brick");
  pages = duplicateTile(pages, "p:hot:kopi", "mains", "copy-kopi");
  return { ...base, id: "saved", version: 3, pages };
}

test("a Manager edits directly; a lower role needs a Manager's PIN; a price is a Manager's from the editor", () => {
  assert.equal(editAccess("manager"), "direct");
  assert.equal(editAccess("finance"), "direct");
  assert.equal(editAccess("admin"), "direct");
  assert.equal(editAccess("cashier"), "approval");
  assert.equal(editAccess("server"), "approval");
  assert.equal(canReprice("manager"), true);
  assert.equal(canReprice("finance"), true);
  assert.equal(canReprice("admin"), true);
  // A Cashier with a Manager's approval to edit the buttons still has no price change.
  assert.equal(canReprice("cashier"), false);
  assert.equal(canReprice("server"), false);
});

test("a colour is one of the 12 curated colours, for one button or a whole section", () => {
  const pages = layoutFromMenu(menuOf(products, sections)).pages;
  assert.equal(updateTile(pages, "p:mains:laksa", { color: "#ff00ff" }), pages);
  assert.equal(updateTile(pages, "p:mains:laksa", { color: "neon" }), pages);
  assert.equal((updateTile(pages, "p:mains:laksa", { color: "teal" })[0]!.tiles[0] as ProductTile).color, "teal");
  assert.equal(colourPage(pages, "drinks", "neon"), pages);
  const drinks = colourPage(pages, "drinks", "sky").find((p) => p.id === "drinks")!;
  const folder = drinks.tiles[0]!;
  assert.equal(folder.color, "sky");
  assert.deepEqual(folder.kind === "folder" ? folder.tiles.map((t) => t.color) : [], ["sky", "sky"]);
});

test("a rename changes the button's label only, never to nothing", () => {
  const pages = layoutFromMenu(menuOf(products, sections)).pages;
  const renamed = updateTile(pages, "p:mains:laksa", { label: "  Big bowl " });
  const t = renamed[0]!.tiles[0] as ProductTile;
  assert.deepEqual([t.label, t.product_id], ["Big bowl", "laksa"]);
  assert.equal(updateTile(pages, "p:mains:laksa", { label: "   " }), pages);
});

test("a duplicate is a second button for the same product, and only a duplicate can be taken off", () => {
  const pages = edited().pages;
  const kopis = pages.flatMap((p) => p.tiles.flatMap((t) => (t.kind === "folder" ? t.tiles : [t]))).filter((t) => t.kind === "product" && t.product_id === "kopi");
  assert.deepEqual(kopis.map((t) => t.id).sort(), ["copy-kopi", "p:hot:kopi"]);
  assert.equal(canRemove(pages, "p:mains:laksa"), false);
  assert.equal(removeTile(pages, "p:mains:laksa"), pages);
  assert.equal(canRemove(pages, "copy-kopi"), true);
  assert.deepEqual(ids(removeTile(pages, "copy-kopi")), ["mains: mee laksa", "drinks: [hot kopi teh]"]);
});

test("moving earlier and later stays within the button's own page or folder", () => {
  const pages = layoutFromMenu(menuOf(products, sections)).pages;
  assert.deepEqual(ids(moveTile(pages, "p:hot:teh", 0)), ["mains: laksa mee", "drinks: [hot teh kopi]"]);
  assert.deepEqual(ids(moveTile(pages, "p:mains:laksa", 99)), ["mains: mee laksa", "drinks: [hot kopi teh]"]);
  assert.deepEqual(positionOf(pages, "p:hot:teh"), { index: 1, count: 2 });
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
  const renamed = { ...r, pages: updateTile(r.pages, "p:mains:laksa", { label: "Big bowl" }) };
  assert.deepEqual(searchMenu(menu, "big"), []);
  assert.equal(tileIndex(renamed).get("laksa")?.color, "brick");
});

test("a product in two sections gets a button in each, with ids of their own", () => {
  const menu = menuOf(products, [
    { id: "mains", name: "Mains", items: ["laksa", "kopi"] },
    { id: "drinks", name: "Drinks", items: ["kopi"] },
  ]);
  const pages = layoutFromMenu(menu).pages;
  const kopis = pages.flatMap((p) => p.tiles).filter((t) => t.kind === "product" && t.product_id === "kopi");
  assert.equal(kopis.length, 2);
  assert.notEqual(kopis[0]!.id, kopis[1]!.id);
  // Editing one leaves the other as it was.
  const edited = updateTile(pages, kopis[0]!.id, { label: "Coffee", color: "teal" });
  const after = edited.flatMap((p) => p.tiles).filter((t) => t.kind === "product" && t.product_id === "kopi");
  assert.deepEqual(after.map((t) => [t.label, t.color]), [["Coffee", "teal"], ["Kopi", "stone"]]);
});

test("saving never drops a button whose product is off the menu for now; it is back as it was when the product returns", () => {
  const menu = menuOf(products, sections);
  const stored: Layout = { ...layoutFromMenu(menu), id: "saved", version: 4 };
  stored.pages = updateTile(stored.pages, "p:mains:laksa", { label: "Big bowl", color: "plum" });
  stored.pages = stored.pages.map((p) => ({ ...p, tiles: p.tiles.map((t) => (t.id === "p:mains:laksa" ? { ...t, access_level: "manager" as const } : t)) }));
  const keep = stored.pages[0]!.tiles[0]!;
  // Laksa is off the menu (archived, seasonal): the editor does not show it, and a manager saves another edit.
  const off = menuOf(products.filter((p) => p.id !== "laksa"), [{ id: "mains", name: "Mains", items: ["mee"] }, ...sections.slice(1)]);
  const draft = editorDraft(stored, off);
  assert.deepEqual(shownTiles(draft.pages[0]!.tiles, off).map((t) => t.id), ["p:mains:mee"]);
  const saved = updateTile(draft.pages, "p:mains:mee", { color: "teal" });
  // The product comes back: its button is there with its label, colour and access level.
  const back = reconcileLayout({ ...stored, pages: saved, version: 5 }, menu);
  assert.deepEqual(back.pages[0]!.tiles.find((t) => t.id === "p:mains:laksa"), keep);
  assert.equal(back.pages[0]!.tiles.find((t) => t.id === "p:mains:mee")?.color, "teal");
});

test("a move over buttons hidden for now lands next to the button it was dropped on", () => {
  const menu = menuOf(products, [{ id: "mains", name: "Mains", items: ["laksa", "mee", "kopi"] }]);
  const off = menuOf(products, [{ id: "mains", name: "Mains", items: ["laksa", "kopi"] }]);
  const pages = editorDraft(layoutFromMenu(menu), off).pages;
  assert.deepEqual(ids(moveTo(pages, "p:mains:kopi", "p:mains:laksa")), ["mains: kopi laksa mee"]);
  assert.deepEqual(ids(moveTo(pages, "p:mains:laksa", "p:mains:kopi")), ["mains: mee kopi laksa"]);
});

test("Reset puts a button's label back to its product's name and its colour to the default", () => {
  const pages = updateTile(layoutFromMenu(menuOf(products, sections)).pages, "p:mains:laksa", { label: "Big bowl", color: "plum" });
  const t = resetTile(pages, "p:mains:laksa", "Laksa")[0]!.tiles[0] as ProductTile;
  assert.deepEqual([t.label, t.color], ["Laksa", "stone"]);
});

test("after a refused first save, the station's buttons are reloaded from the register, not from a station record that lags", async () => {
  // Two stations each saved a first layout; this device still thinks station 1 has none.
  const saved: Record<string, Layout> = {
    l1: { ...edited(), id: "l1", version: 1 },
    l2: { ...edited(), id: "l2", version: 1, pages: [] },
  };
  const read: string[] = [];
  const io = {
    stations: async () => [{ id: "s1", layout_id: "l1" }, { id: "s2", layout_id: "l2" }],
    layout: async (id: string) => (read.push(id), saved[id]!),
  };
  const r = await reloadStationButtons(io, "s1");
  assert.equal(r.layoutId, "l1");
  assert.equal(r.layout?.version, 1);
  assert.deepEqual(read, ["l1"]);
  assert.deepEqual(await reloadStationButtons({ ...io, stations: async () => [{ id: "s1", layout_id: null }] }, "s1"), { layoutId: null, layout: null });
});
