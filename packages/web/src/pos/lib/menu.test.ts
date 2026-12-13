import assert from "node:assert/strict";
import { test } from "node:test";
import type { CompiledMenu, CompiledProduct } from "../api/types";
import { searchMenu } from "./menu";

const product = (id: string, name: string, more: Partial<CompiledProduct> = {}) => ({ id, name, sku: null, kitchen_name: null, ...more }) as CompiledProduct;
const menuOf = (products: CompiledProduct[], onMenu = products.map((p) => p.id)) =>
  ({
    menu: { id: "m", name: "All day", sections: [{ id: "s", name: "Mains", parent_id: null, sort: 0, available_now: true, items: onMenu.map((product_id, sort) => ({ product_id, sort })) }] },
    products: Object.fromEntries(products.map((p) => [p.id, p])),
  }) as unknown as CompiledMenu;

const menu = menuOf(
  [
    product("cafe", "Café latte", { sku: "CAFÉ-1" }),
    product("creme", "Crème brûlée"),
    product("iced", "Iced café", { kitchen_name: "ICE CAFE" }),
    product("lodz", "Łódź pierogi"),
    product("strasse", "Straße fries"),
    product("greek", "Μεσογειακή σαλάτα"),
    product("nfd", "Crêpe".normalize("NFD")),
    product("off", "Cafe off menu"),
  ],
  ["cafe", "creme", "iced", "lodz", "strasse", "greek", "nfd"],
);
const ids = (q: string) => searchMenu(menu, q).map((p) => p.id);

test("finds a name typed without its accents or case, and the reverse", () => {
  assert.deepEqual(ids("CREME"), ["creme"]);
  assert.deepEqual(ids("brûlée"), ["creme"]);
  assert.deepEqual(ids("crepe"), ["nfd"]);
  assert.deepEqual(ids("Crêpe"), ["nfd"]);
});

test("letters with no accent to drop, and a Greek final sigma", () => {
  assert.deepEqual(ids("lodz"), ["lodz"]);
  assert.deepEqual(ids("strasse"), ["strasse"]);
  assert.deepEqual(ids("ΜΕΣ"), ["greek"]);
});

test("searches the SKU and kitchen name too, only the menu's items, a name that starts with the query first", () => {
  assert.deepEqual(ids("cafe-1"), ["cafe"]);
  assert.deepEqual(ids("cafe"), ["cafe", "iced"]);
  assert.deepEqual(ids("ice cafe"), ["iced"]);
});

test("a query of only spaces or only accent marks is no search", () => {
  assert.deepEqual(ids("   "), []);
  assert.deepEqual(ids("́̈"), []);
  assert.deepEqual(ids(" ́ latte "), ["cafe"]);
});

test("folds each product once a search, not again while sorting", () => {
  const many = menuOf(Array.from({ length: 200 }, (_, i) => product(`p${i}`, `Café ${String((i * 37) % 200).padStart(3, "0")}`)));
  const normalize = String.prototype.normalize;
  let calls = 0;
  String.prototype.normalize = function (this: string, form?: string) {
    calls++;
    return normalize.call(this, form);
  };
  try {
    assert.equal(searchMenu(many, "cafe", 200).length, 200);
  } finally {
    String.prototype.normalize = normalize;
  }
  // Two normalize() a fold: the query once, then each product's name, SKU and kitchen name once.
  assert.ok(calls <= 2 * (1 + 3 * 200), `${calls} normalize() calls`);
});

test("ranks every match before the limit cuts, so a name that starts with the query is kept", () => {
  const others = Array.from({ length: 70 }, (_, i) => product(`o${i}`, `Iced cafe ${String(i).padStart(2, "0")}`));
  const long = menuOf([...others, product("late", "Café crème")]);
  const found = searchMenu(long, "cafe").map((p) => p.id);
  assert.equal(found.length, 60);
  assert.equal(found[0], "late");
});
