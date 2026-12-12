import { describe, expect, it } from "vitest";
import { canMergeInto, modifierChoiceKey } from "./lines.js";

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

describe("canMergeInto", () => {
  const order = { frozen: false, bills: 1, named: new Set<string>() };
  const line = { id: "l1", product_id: "p", status: "pending", seat_no: null, course_no: null, notes: null, open_price: null, added_by_id: "s1", round_id: null, modifiers: [] };
  it("the same item by the same staff member merges; notes compare trimmed, a price only when both are known", () => {
    expect(canMergeInto(line, { ...line, id: "l2", notes: " " }, order)).toBe(true);
    expect(canMergeInto({ ...line, unit_price: 100 }, line, order)).toBe(true);
    expect(canMergeInto({ ...line, unit_price: 100 }, { ...line, unit_price: 120 }, order)).toBe(false);
  });
  it("a line with other allergy flags is another line; the same flags in any order are the same", () => {
    expect(canMergeInto(line, { ...line, allergy_flags: ["peanuts"] }, order)).toBe(false);
    expect(canMergeInto({ ...line, allergy_flags: ["peanuts"] }, { ...line, allergy_flags: ["peanuts", "milk"] }, order)).toBe(false);
    expect(canMergeInto({ ...line, allergy_flags: ["milk", "peanuts"] }, { ...line, allergy_flags: ["peanuts", "milk"] }, order)).toBe(true);
    expect(canMergeInto({ ...line, allergy_flags: [] }, { ...line, allergy_flags: null }, order)).toBe(true);
  });
  it("compares who added a line by staff id, and never merges without one", () => {
    expect(canMergeInto(line, { ...line, added_by_id: "s2" }, order)).toBe(false);
    expect(canMergeInto({ ...line, added_by_id: null }, { ...line, added_by_id: null }, order)).toBe(false);
  });
  it("never: a sent line, another status, an open price, a QR item, a frozen or split order, a named line", () => {
    expect(canMergeInto({ ...line, status: "fired" }, { ...line, status: "fired" }, order)).toBe(false);
    expect(canMergeInto({ ...line, status: "held" }, line, order)).toBe(false);
    expect(canMergeInto({ ...line, open_price: 500 }, line, order)).toBe(false);
    expect(canMergeInto({ ...line, round_id: "r" }, line, order)).toBe(false);
    expect(canMergeInto(line, line, { ...order, frozen: true })).toBe(false);
    expect(canMergeInto(line, line, { ...order, bills: 2 })).toBe(false);
    expect(canMergeInto(line, line, { ...order, named: new Set(["l1"]) })).toBe(false);
    expect(canMergeInto(line, { ...line, seat_no: 2 }, order)).toBe(false);
    expect(canMergeInto(line, { ...line, modifiers: [{ group_id: "g", product_id: "a" }] }, order)).toBe(false);
  });
});
