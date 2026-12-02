import { describe, expect, it } from "vitest";
import { fromPrice, type FromPriceGroup } from "./from-price";

type Opt = number | { price: number; child?: string };
const group = (min_select: number, opts: Opt[], max_per_modifier = 1): FromPriceGroup => ({ min_select, max_per_modifier, options: opts.map((o) => (typeof o === "number" ? { price: o, child_group_id: null } : { price: o.price, child_group_id: o.child ?? null })) });
/** The product's groups are g0, g1, ...; `extra` adds child groups by id. */
const from = (price: number, top: FromPriceGroup[], extra: Record<string, FromPriceGroup> = {}) => {
  const groups: Record<string, FromPriceGroup> = { ...extra };
  top.forEach((g, i) => (groups[`g${i}`] = g));
  return fromPrice(price, top.map((_, i) => `g${i}`), groups);
};

describe("fromPrice", () => {
  it("is the cheapest option of a required group (choose 1) for an item with no price of its own", () => {
    expect(from(0, [group(1, [1800, 900, 6400])])).toBe(900);
  });
  it("leaves optional groups out", () => {
    expect(from(0, [group(0, [100, 200])])).toBeNull();
    expect(from(0, [group(1, [900, 1800]), group(0, [50])])).toBe(900);
  });
  it("adds the minimums of several required groups", () => {
    expect(from(0, [group(1, [900, 1800]), group(1, [300, 200])])).toBe(1100);
  });
  it("takes as many picks as a group needs, the cheapest first, each option up to its limit", () => {
    expect(from(0, [group(2, [500, 100, 300])])).toBe(400);
    expect(from(0, [group(3, [500, 100], 2)])).toBe(700);
  });
  it("is null for an item with a price of its own, or with no required group", () => {
    expect(from(1200, [group(1, [900])])).toBeNull();
    expect(from(0, [])).toBeNull();
    expect(fromPrice(0, ["gone"], {})).toBeNull();
  });
  it("is null when the required picks add nothing: the plain price shows, never 'from $0.00'", () => {
    expect(from(0, [group(1, [0, 0])])).toBeNull();
    expect(from(0, [group(1, [0, 500])])).toBeNull();
  });
  it("is never below zero", () => {
    expect(from(0, [group(1, [-200, 500])])).toBeNull();
    expect(from(0, [group(1, [900]), group(1, [-300])])).toBe(600);
    expect(from(0, [group(1, [100]), group(1, [-300])])).toBeNull();
  });
  it("follows a required nested group: the child group of the cheapest whole path", () => {
    // Glass 900 needs a pour (+300 at least); Bottle 1100 needs nothing more: from $11.00, not $9.00.
    expect(from(0, [group(1, [{ price: 900, child: "pour" }, 1100])], { pour: group(1, [500, 300]) })).toBe(1100);
    // Glass 900 + cheapest pour 100 = 1000 beats Bottle 1100.
    expect(from(0, [group(1, [{ price: 900, child: "pour" }, 1100])], { pour: group(1, [500, 100]) })).toBe(1000);
    // An optional child adds nothing; an archived child (not in the compiled menu) is not asked for.
    expect(from(0, [group(1, [{ price: 900, child: "extra" }])], { extra: group(0, [200]) })).toBe(900);
    expect(from(0, [group(1, [{ price: 900, child: "gone" }])])).toBe(900);
  });
  it("shows no 'from' when a group needs several picks and one of its options brings a required child group", () => {
    expect(from(0, [group(2, [{ price: 100, child: "pour" }, 200, 300])], { pour: group(1, [50]) })).toBeNull();
  });
  it("is null when a required group cannot be satisfied", () => {
    expect(from(0, [group(3, [100, 200])])).toBeNull();
    expect(from(0, [group(1, [{ price: 900, child: "empty" }])], { empty: group(1, []) })).toBeNull();
  });
});
