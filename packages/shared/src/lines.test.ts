import { describe, expect, it } from "vitest";
import { modifierChoiceKey } from "./lines.js";

describe("modifierChoiceKey", () => {
  it("is the same for the same choices in any order, and a missing quantity is one", () => {
    expect(modifierChoiceKey([{ group_id: "g", product_id: "a" }, { group_id: "g", product_id: "b", quantity: 1 }])).toBe(modifierChoiceKey([{ group_id: "g", product_id: "b" }, { group_id: "g", product_id: "a", quantity: 1 }]));
  });
  it("tells apart another option, another count of one option, and none", () => {
    const keys = [[], [{ group_id: "g", product_id: "a" }], [{ group_id: "g", product_id: "a", quantity: 2 }], [{ group_id: "h", product_id: "a" }]].map(modifierChoiceKey);
    expect(new Set(keys).size).toBe(4);
  });
});
