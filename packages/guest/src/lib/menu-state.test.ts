import { describe, expect, it } from "vitest";
import { itemState, NOT_AVAILABLE } from "./menu-state";
import type { CompiledProduct, CompiledSection } from "./types";

// The register's reasons, as the compiled menu gives them (services/menu.ts): never shown to a diner as they are.
const AT_THIS_TIME = "Not available at this time";
const OUTLET_OR_CHANNEL = "Not available at this outlet or channel";

const dish = (over: Partial<CompiledProduct> = {}) => ({ id: "p-1", sold_out: false, available_now: true, unavailable_reason: null, ...over }) as CompiledProduct;
const closedDish = (reason: string) => dish({ available_now: false, unavailable_reason: reason });
const section = (open: boolean) => ({ id: "s-1", name: "Breakfast", parent_id: null, sort: 0, available_now: open, items: [] }) as CompiledSection;

describe("a dish's row in a closed section", () => {
  it("on the menu, carries no reason of its own: the line under the heading says it", () => {
    expect(itemState(dish(), section(false), true)).toEqual({ state: "unavailable", reason: null });
    expect(itemState(closedDish(AT_THIS_TIME), section(false), true)).toEqual({ state: "unavailable", reason: null });
    expect(itemState(closedDish(OUTLET_OR_CHANNEL), section(false), true)).toEqual({ state: "unavailable", reason: null });
  });
  it("in search results, where there is no heading, carries one plain reason", () => {
    expect(itemState(dish(), section(false), true, true)).toEqual({ state: "unavailable", reason: NOT_AVAILABLE });
    expect(itemState(closedDish(AT_THIS_TIME), section(false), true, true)).toEqual({ state: "unavailable", reason: NOT_AVAILABLE });
    expect(itemState(closedDish(OUTLET_OR_CHANNEL), section(false), true, true)).toEqual({ state: "unavailable", reason: NOT_AVAILABLE });
  });
  it("is sold out before it is closed", () => {
    expect(itemState(dish({ sold_out: true, available_now: false, unavailable_reason: "Sold out" }), section(false), true, true)).toEqual({ state: "sold_out", reason: null });
  });
});

describe("a dish's row in an open section", () => {
  it("gives the plain reason whatever the register's, never its staff words", () => {
    expect(itemState(closedDish(AT_THIS_TIME), section(true), true).reason).toBe(NOT_AVAILABLE);
    expect(itemState(closedDish(OUTLET_OR_CHANNEL), section(true), true).reason).toBe(NOT_AVAILABLE);
    expect(itemState(closedDish(OUTLET_OR_CHANNEL), section(true), true, true).reason).toBe(NOT_AVAILABLE);
  });
  it("is orderable, or browse-only when the table cannot order", () => {
    expect(itemState(dish(), section(true), true).state).toBe("orderable");
    expect(itemState(dish(), section(true), false).state).toBe("browse");
  });
});
