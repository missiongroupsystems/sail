import { describe, expect, it } from "vitest";
import { modifierChoiceKey } from "./lines.js";

describe("modifierChoiceKey", () => {
  it("is the same for the same choices in any order, and a missing quantity is one", () => {
    expect(modifierChoiceKey([{ group_id: "g", product_id: "a" }, { group_id: "g", product_id: "b", quantity: 1 }])).toBe(modifierChoiceKey([{ group_id: "g", product_id: "b" }, { group_id: "g", product_id: "a", quantity: 1 }]));
  });
  it("tells apart another option, another count of one option, and none", () => {
    const keys = [[], [{ group_id: "g", product_id: "a" }], [{ group_id: "g", product_id: "a", quantity: 2 }], [{ group_id: "h", product_id: "a" }]].map((ms) => modifierChoiceKey(ms));
    expect(new Set(keys).size).toBe(4);
  });
  it("with prices, the same choices at another price are another key", () => {
    const at = (price: number) => [{ group_id: "g", product_id: "a", price }];
    expect(modifierChoiceKey(at(150))).toBe(modifierChoiceKey(at(200)));
    expect(modifierChoiceKey(at(150), { prices: true })).not.toBe(modifierChoiceKey(at(200), { prices: true }));
    expect(modifierChoiceKey(at(150), { prices: true })).toBe(modifierChoiceKey(at(150), { prices: true }));
  });
});
