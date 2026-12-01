import { describe, expect, it } from "vitest";
import { fromPrice, type FromPriceGroup } from "./from-price";

const group = (min_select: number, prices: number[], max_per_modifier = 1): FromPriceGroup => ({ min_select, max_per_modifier, options: prices.map((price) => ({ price })) });

describe("fromPrice", () => {
  it("is the cheapest option of a required group (choose 1) for an item with no price of its own", () => {
    expect(fromPrice(0, [group(1, [1800, 900, 6400])])).toBe(900);
  });
  it("leaves optional groups out", () => {
    expect(fromPrice(0, [group(0, [100, 200])])).toBeNull();
    expect(fromPrice(0, [group(1, [900, 1800]), group(0, [50])])).toBe(900);
  });
  it("adds the minimums of several required groups", () => {
    expect(fromPrice(0, [group(1, [900, 1800]), group(1, [300, 200])])).toBe(1100);
  });
  it("takes as many picks as a group needs, the cheapest first, each option up to its limit", () => {
    expect(fromPrice(0, [group(2, [500, 100, 300])])).toBe(400);
    expect(fromPrice(0, [group(3, [500, 100], 2)])).toBe(700);
  });
  it("is null for an item with a price of its own, or with no required group", () => {
    expect(fromPrice(1200, [group(1, [900])])).toBeNull();
    expect(fromPrice(0, [])).toBeNull();
    expect(fromPrice(0, [undefined])).toBeNull();
  });
});
