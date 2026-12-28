import { describe, expect, it } from "vitest";
import { itemState, SECTION_CLOSED } from "./menu-state";
import type { CompiledProduct, CompiledSection } from "./types";

const dish = (over: Partial<CompiledProduct> = {}) => ({ id: "p-1", sold_out: false, available_now: true, unavailable_reason: null, ...over }) as CompiledProduct;
const section = (open: boolean) => ({ id: "s-1", name: "Breakfast", parent_id: null, sort: 0, available_now: open, items: [] }) as CompiledSection;

describe("a dish's row in a closed section", () => {
  it("on the menu, carries no line of its own: the heading says it once", () => {
    expect(itemState(dish(), section(false), true)).toEqual({ state: "unavailable", reason: null });
  });
  it("in search results, where there is no heading, carries the section's reason", () => {
    expect(itemState(dish(), section(false), true, true)).toEqual({ state: "unavailable", reason: SECTION_CLOSED });
  });
  it("keeps its own reason when it differs from the heading, on the menu and in search", () => {
    const own = dish({ available_now: false, unavailable_reason: "Not available at this time" });
    expect(itemState(own, section(false), true)).toEqual({ state: "unavailable", reason: "Not available at this time" });
    expect(itemState(own, section(false), true, true)).toEqual({ state: "unavailable", reason: "Not available at this time" });
  });
  it("does not repeat its own reason when it is the heading's", () => {
    expect(itemState(dish({ available_now: false, unavailable_reason: SECTION_CLOSED }), section(false), true)).toEqual({ state: "unavailable", reason: null });
  });
  it("is sold out before it is closed", () => {
    expect(itemState(dish({ sold_out: true }), section(false), true, true)).toEqual({ state: "sold_out", reason: null });
  });
});

describe("a dish's row in an open section", () => {
  it("gives its own reason, or the plain one, when it is unavailable", () => {
    expect(itemState(dish({ available_now: false, unavailable_reason: "Not available at this time" }), section(true), true).reason).toBe("Not available at this time");
    expect(itemState(dish({ available_now: false }), section(true), true).reason).toBe(SECTION_CLOSED);
  });
  it("is orderable, or browse-only when the table cannot order", () => {
    expect(itemState(dish(), section(true), true).state).toBe("orderable");
    expect(itemState(dish(), section(true), false).state).toBe("browse");
  });
});
