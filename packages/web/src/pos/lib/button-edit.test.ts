import assert from "node:assert/strict";
import { test } from "node:test";
import type { CompiledMenu, CompiledProduct, Layout, LayoutPage, ProductTile } from "../api/types";
import { afterReload, editHint, editorLoadError, guardLeave, priceKeyed, ownPriceNote, canRemove, canReprice, colourPage, DRAG_PX, duplicateTile, editAccess, editorDraft, moveTile, moveTo, positionOf, pressMoved, pressStart, releasedAsTap, reloadStationButtons, removeTile, resetTile, shownTiles, updateTile } from "./button-edit";
import { layoutFromMenu, reconcileLayout, searchMenu, tileIndex } from "./menu";
import { layoutAccessViolation } from "@sail/shared";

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

test("after a refused save with no layout and no menu yet, the edit stays stale until a fresh base exists", () => {
  const none = { layoutId: null, layout: null };
  assert.deepEqual(afterReload(none, undefined), { base: null, stale: true });
  const menu = menuOf(products, sections);
  assert.deepEqual(afterReload(none, menu), { base: layoutFromMenu(menu), stale: false });
  const theirs = { ...edited(), id: "l1", version: 7 };
  assert.deepEqual(afterReload({ layoutId: "l1", layout: theirs }, undefined), { base: theirs, stale: false });
});

test("a press that never went past the drag distance is a tap, even after a hold lifted the button", () => {
  let g = pressStart(100, 100);
  g = pressMoved(g, 104, 103);
  assert.equal(releasedAsTap(g), true);
  g = pressMoved(g, 100 + DRAG_PX, 100);
  assert.equal(releasedAsTap(g), false);
  // Back where it started: it was carried, so it is still a move.
  g = pressMoved(g, 100, 100);
  assert.equal(releasedAsTap(g), false);
});

const at = (id: string, productId: string, label: string, color = "stone", level: ProductTile["access_level"] = "everyone"): ProductTile => ({ id, kind: "product", product_id: productId, label, color, access_level: level });
const allIds = (l: Layout) => l.pages.flatMap((p) => p.tiles.flatMap((t) => [t.id, ...(t.kind === "folder" ? t.tiles.map((x) => x.id) : [])]));

test("old ids are made unique on load: the first keeps its id, a later one takes the per-section form, nothing else changes", () => {
  const menu = menuOf(products, sections);
  const legacy: Layout = {
    id: "saved",
    brand_id: "b",
    name: "Bar",
    version: 2,
    pages: [
      { id: "mains", name: "Mains", tiles: [at("p:laksa", "laksa", "Big", "rose", "manager"), at("p:mee", "mee", "Mee"), at("p:laksa", "laksa", "Small", "teal", "cashier")] },
      { id: "drinks", name: "Drinks", tiles: [at("p:laksa", "laksa", "Laksa"), { id: "hot", kind: "folder", label: "Hot", color: "stone", access_level: "everyone", tiles: [at("p:kopi", "kopi", "Kopi"), at("p:teh", "teh", "Teh"), at("p:kopi", "kopi", "Kopi 2", "sky")] }] },
    ],
  };
  const draft = editorDraft(legacy, menu);
  assert.deepEqual(allIds(draft), ["p:laksa", "p:mee", "p:mains:laksa", "p:drinks:laksa", "hot", "p:kopi", "p:teh", "p:hot:kopi"]);
  assert.equal(new Set(allIds(draft)).size, allIds(draft).length);
  const strip = (l: Layout) => l.pages.flatMap((p) => p.tiles.flatMap((t) => [t, ...(t.kind === "folder" ? t.tiles : [])])).map(({ label, color, access_level }) => [label, color, access_level]);
  assert.deepEqual(strip(draft), strip(legacy));
  // The same every time, and already unique ids are left alone.
  assert.deepEqual(editorDraft(legacy, menu), draft);
  assert.deepEqual(editorDraft(draft, menu), draft);
});

test("a product listed twice in one section: two buttons with ids of their own, from the menu or from old ids", () => {
  const menu = menuOf(products, [{ id: "mains", name: "Mains", items: ["laksa", "mee", "laksa"] }]);
  assert.deepEqual(allIds(layoutFromMenu(menu)), ["p:mains:laksa", "p:mains:mee", "p:mains:laksa:2"]);
  const legacy: Layout = { id: "saved", brand_id: "b", name: "Bar", version: 1, pages: [{ id: "mains", name: "Mains", tiles: [at("p:laksa", "laksa", "Laksa"), at("p:mee", "mee", "Mee"), at("p:laksa", "laksa", "Laksa"), at("p:laksa", "laksa", "Laksa")] }] };
  assert.deepEqual(allIds(editorDraft(legacy, menu)), ["p:laksa", "p:mee", "p:mains:laksa", "p:mains:laksa:2"]);
});

test("Colour a section leaves hidden buttons as they were; a folder whose buttons are all hidden is hidden too", () => {
  const menu = menuOf(products, [{ id: "mains", name: "Mains", items: ["laksa", "kopi"] }]);
  const pages: LayoutPage[] = [
    {
      id: "mains",
      name: "Mains",
      tiles: [
        at("a", "laksa", "Laksa"),
        at("b", "gone", "Gone"),
        { id: "f1", kind: "folder", label: "Old", color: "stone", access_level: "everyone", tiles: [at("c", "gone", "Gone")] },
        { id: "f2", kind: "folder", label: "Drinks", color: "stone", access_level: "everyone", tiles: [at("d", "kopi", "Kopi"), at("e", "gone", "Gone")] },
      ],
    },
  ];
  assert.deepEqual(shownTiles(pages[0]!.tiles, menu).map((t) => t.id), ["a", "f2"]);
  const colours = (ps: LayoutPage[]) => ps[0]!.tiles.flatMap((t) => [`${t.id}:${t.color}`, ...(t.kind === "folder" ? t.tiles.map((x) => `${x.id}:${x.color}`) : [])]);
  assert.deepEqual(colours(colourPage(pages, "mains", "brick", menu)), ["a:brick", "b:stone", "f1:stone", "c:stone", "f2:brick", "d:brick", "e:stone"]);
});

test("the price sheet says when the order type has a price of its own that the change leaves alone", () => {
  const money = (c: number) => `$${(c / 100).toFixed(2)}`;
  const p = product("laksa", "Laksa", { price: 1600, prices_by_order_type: { takeaway: 1500 } } as Partial<CompiledProduct>);
  assert.equal(ownPriceNote(p, "takeaway", money), "Takeaway has its own price, $15.00, and keeps it.");
  assert.equal(ownPriceNote(p, "dine_in", money), null);
  // The same as the base price: nothing to say.
  assert.equal(ownPriceNote({ ...p, prices_by_order_type: { takeaway: 1600 } }, "takeaway", money), null);
});

test("the edit-mode hint: hold and drag by touch, drag with a mouse", () => {
  assert.equal(editHint(false), "Tap a button to edit it. Hold and drag to move it.");
  assert.equal(editHint(true), "Tap a button to edit it. Drag to move it.");
});

test("every change the editor offers is one the register accepts below Admin: no 403 for a Manager", () => {
  const menu = menuOf([...products, product("wine", "Wine")], [...sections, { id: "bar", name: "Bar", items: ["wine"] }]);
  // An Admin gave Laksa two levels, Kopi one above the default, and left an old shared id; Wine is new to the menu.
  const stored: Layout = {
    id: "saved",
    brand_id: "b",
    name: "Bar",
    version: 4,
    pages: [
      { id: "mains", name: "Mains", tiles: [at("a", "laksa", "Laksa", "stone", "admin"), at("a2", "laksa", "Laksa"), at("p:mee", "mee", "Mee"), at("p:mee", "mee", "Mee", "sky", "cashier")] },
      { id: "drinks", name: "Drinks", tiles: [{ id: "hot", kind: "folder", label: "Hot", color: "stone", access_level: "manager", tiles: [at("k", "kopi", "Kopi", "stone", "manager"), at("p:teh", "teh", "Teh")] }] },
    ],
  };
  const draft = editorDraft(stored, menu);
  const ok = (pages: LayoutPage[], what: string) => assert.equal(layoutAccessViolation(stored.pages, pages), null, what);
  ok(draft.pages, "the draft as opened");
  const every = allIds(draft).filter((id) => id !== "hot");
  for (const id of every) {
    for (const p of draft.pages) ok(duplicateTile(draft.pages, id, p.id, `dup-${id}`), `duplicate ${id} onto ${p.id}`);
    ok(removeTile(draft.pages, id), `remove ${id}`);
    ok(moveTile(updateTile(resetTile(draft.pages, id, "X"), id, { label: "Y", color: "teal" }), id, 0), `edit and move ${id}`);
  }
  ok(colourPage(draft.pages, "drinks", "rose", menu), "colour a section");
  // Every button taken off one by one, as far as the editor lets it.
  let pages = draft.pages;
  for (const id of every) pages = removeTile(pages, id);
  ok(pages, "remove all the editor allows");
});

test("the price keypad: the first key replaces the price it opened with; backspace on it clears it", () => {
  // $16.00 shown, 1-6-0 typed: $1.60, not $16,001.60.
  let d = { digits: "1600", touched: false };
  for (const key of ["1", "6", "0"]) d = priceKeyed(d, (d.digits + key).replace(/^0+(?=\d)/, ""));
  assert.deepEqual(d, { digits: "160", touched: true });
  assert.deepEqual(priceKeyed({ digits: "1600", touched: false }, "16000"), { digits: "0", touched: true });
  assert.deepEqual(priceKeyed({ digits: "1600", touched: false }, "160000"), { digits: "0", touched: true });
  assert.deepEqual(priceKeyed({ digits: "1600", touched: false }, "160"), { digits: "", touched: true });
  // Once typed, keys add and remove as on any keypad.
  assert.deepEqual(priceKeyed({ digits: "16", touched: true }, "1"), { digits: "1", touched: true });
  assert.deepEqual(priceKeyed({ digits: "16", touched: true }, "165"), { digits: "165", touched: true });
});

test("a way out while a save is in flight waits for it: leaves when it is saved, stays when it is not, never asks", async () => {
  const run = async (saving: Promise<boolean> | null) => {
    const seen: string[] = [];
    guardLeave(() => saving, () => seen.push("asked"))(() => seen.push("left"));
    await saving;
    await Promise.resolve();
    return seen;
  };
  assert.deepEqual(await run(Promise.resolve(true)), ["left"]);
  assert.deepEqual(await run(Promise.resolve(false)), []);
  assert.deepEqual(await run(null), ["asked"]);
  // Two taps while it saves: only the last is followed.
  const seen: string[] = [];
  const saving = Promise.resolve(true);
  const guard = guardLeave(() => saving, () => seen.push("asked"));
  guard(() => seen.push("tables"));
  guard(() => seen.push("orders"));
  await saving;
  await Promise.resolve();
  assert.deepEqual(seen, ["orders"]);
});

test("buttons that cannot be read are said, with Retry, instead of placeholders for ever", () => {
  const down = new Error("unreachable");
  // No layout of its own: its buttons come from the menu, so a menu (or its channel) not read is the failure.
  assert.equal(editorLoadError({ ready: false, layoutId: null, layout: null, link: null, menu: down }), down);
  assert.equal(editorLoadError({ ready: false, layoutId: null, layout: null, link: down, menu: null }), down);
  // Its own layout: that layout not read is.
  assert.equal(editorLoadError({ ready: false, layoutId: "l", layout: down, link: null, menu: null }), down);
  assert.equal(editorLoadError({ ready: false, layoutId: "l", layout: null, link: null, menu: down }), null);
  // Still on its way, or already there: nothing to say.
  assert.equal(editorLoadError({ ready: false, layoutId: null, layout: null, link: null, menu: null }), null);
  assert.equal(editorLoadError({ ready: true, layoutId: null, layout: null, link: null, menu: down }), null);
});
