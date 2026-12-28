import { foldQuery } from "@sail/ui";
import { describe, expect, it } from "vitest";
import { searchGuestMenu } from "./menu-search";
import type { CompiledMenu, CompiledProduct } from "./types";

const product = (id: string, name: string, open_price = false) => ({ id, name, open_price }) as CompiledProduct;
const products = [product("cafe", "Café latte"), product("creme", "Crème brûlée"), product("lodz", "Łódź pierogi"), product("greek", "Μεσογειακή σαλάτα"), product("nfd", "Crêpe".normalize("NFD")), product("open", "Café of the day", true)];
const menu = {
  menu: {
    sections: [
      { id: "drinks", name: "Drinks", parent_id: null, sort: 0, available_now: true, items: [{ product_id: "cafe", sort: 1 }, { product_id: "open", sort: 0 }] },
      { id: "sweets", name: "Sweets", parent_id: null, sort: 1, available_now: true, items: ["creme", "lodz", "greek", "nfd", "cafe"].map((product_id, sort) => ({ product_id, sort })) },
    ],
  },
  products: Object.fromEntries(products.map((p) => [p.id, p])),
} as unknown as CompiledMenu;
const find = (typed: string) => searchGuestMenu(menu, foldQuery(typed)).map(({ p, section }) => `${p.id}@${section.id}`);

// A dish listed in a closed section and an open one: search puts it under the open one, whichever comes first.
const twice = (closedFirst: boolean, soldOut = false) => {
  const toast = { id: "toast", name: "Kaya toast", open_price: false, sold_out: soldOut } as CompiledProduct;
  const closed = { id: "breakfast", name: "Breakfast", parent_id: null, sort: 0, available_now: false, items: [{ product_id: "toast", sort: 0 }] };
  const open = { id: "snacks", name: "Snacks", parent_id: null, sort: 1, available_now: true, items: [{ product_id: "toast", sort: 0 }] };
  const m = { menu: { sections: closedFirst ? [closed, open] : [open, closed] }, products: { toast } } as unknown as CompiledMenu;
  return searchGuestMenu(m, foldQuery("kaya")).map(({ p, section }) => `${p.id}@${section.id}`);
};

describe("the guest menu search", () => {
  it("leaves accents and case out, both ways", () => {
    expect(find("CREME")).toEqual(["creme@sweets"]);
    expect(find("brûlée")).toEqual(["creme@sweets"]);
    expect(find("crepe")).toEqual(["nfd@sweets"]);
  });
  it("reads letters with no accent to drop, and a Greek final sigma", () => {
    expect(find("lodz")).toEqual(["lodz@sweets"]);
    expect(find("ΜΕΣ")).toEqual(["greek@sweets"]);
  });
  it("lists each item once, under its first section, and never an open-price item", () => {
    expect(find("cafe")).toEqual(["cafe@drinks"]);
  });
  it("lists a dish in a closed and an open section under the open one, in either order", () => {
    expect(twice(true)).toEqual(["toast@snacks"]);
    expect(twice(false)).toEqual(["toast@snacks"]);
  });
  it("lists a dish whose every section is closed once, under its first", () => {
    const m = { menu: { sections: ["a", "b"].map((id) => ({ id, name: id, parent_id: null, sort: 0, available_now: false, items: [{ product_id: "toast", sort: 0 }] })) }, products: { toast: { id: "toast", name: "Kaya toast", open_price: false } } } as unknown as CompiledMenu;
    expect(searchGuestMenu(m, foldQuery("kaya")).map(({ section }) => section.id)).toEqual(["a"]);
  });
  it("only spaces or only accent marks is no search", () => {
    expect(find("   ")).toEqual([]);
    expect(find("́")).toEqual([]);
  });
});
