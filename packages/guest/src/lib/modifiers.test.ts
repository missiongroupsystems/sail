import { describe, expect, it } from "vitest";
import { toModifiers, unmetRequirement } from "./modifiers";
import type { CompiledMenu, CompiledProduct } from "./types";

// A box of four: four flavours in all, each up to three times.
const option = (id: string, name: string) => ({ product_id: id, name, price: 0, child_group_id: null, is_default: false, sort: 0 });
const menu = { modifier_groups: { g: { id: "g", name: "Flavours", min_select: 4, max_select: 4, max_per_modifier: 3, options: [option("ondeh", "Ondeh ondeh"), option("pandan", "Pandan")] } } } as unknown as CompiledMenu;
const box = { id: "box", name: "Kueh box of four", modifier_groups: ["g"] } as unknown as CompiledProduct;

describe("a group that allows an option several times", () => {
  it("counts every unit towards the group's choices, as the register does", () => {
    expect(unmetRequirement(menu, box, { g: [{ id: "ondeh", quantity: 3 }] })?.message).toBe("Choose 1 more: Flavours");
    expect(unmetRequirement(menu, box, { g: [{ id: "ondeh", quantity: 3 }, { id: "pandan", quantity: 1 }] })).toBeNull();
  });
  it("sends each option with its count", () => {
    expect(toModifiers(menu, box, { g: [{ id: "ondeh", quantity: 3 }, { id: "pandan", quantity: 1 }] }).map((m) => [m.product_id, m.quantity])).toEqual([["ondeh", 3], ["pandan", 1]]);
  });
});
