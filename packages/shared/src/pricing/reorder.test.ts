import { describe, expect, it } from "vitest";
import { sortRules } from "./engine.js";
import { lastPriority, reorderPriorities, type RankedRule } from "./reorder.js";

/** The list after the changes, in the register's order. */
function apply(rules: RankedRule[], changes: Map<string, { from: number; to: number }>) {
  return sortRules(rules.map((r) => ({ ...r, priority: changes.get(r.id)?.to ?? r.priority }))).map((r) => r.id);
}

describe("reorderPriorities", () => {
  const spaced: RankedRule[] = [
    { id: "a", priority: 10 },
    { id: "b", priority: 20 },
    { id: "c", priority: 30 },
  ];

  it("changes nothing when the order is the same", () => {
    expect(reorderPriorities(spaced, ["a", "b", "c"]).size).toBe(0);
    expect(reorderPriorities(spaced, []).size).toBe(0);
  });

  it("moving the last rule to the top changes only that rule", () => {
    const changes = reorderPriorities(spaced, ["c", "a", "b"]);
    expect([...changes.keys()]).toEqual(["c"]);
    expect(apply(spaced, changes)).toEqual(["c", "a", "b"]);
  });

  it("a rule moved between two others takes a number between them", () => {
    const changes = reorderPriorities(spaced, ["a", "c", "b"]);
    expect(changes.size).toBe(1);
    expect(apply(spaced, changes)).toEqual(["a", "c", "b"]);
  });

  it("rules that all share one number are told apart, changing as few as the numbers allow", () => {
    const tied: RankedRule[] = ["a", "b", "c", "d"].map((id) => ({ id, priority: 50 }));
    // [order, rules changed]: a swap in the middle needs two, as no whole number sits between 50 and 50.
    for (const [order, n] of [[["d", "a", "b", "c"], 1], [["b", "c", "d", "a"], 1], [["b", "a", "c", "d"], 1], [["a", "c", "b", "d"], 2]] as const) {
      const changes = reorderPriorities(tied, order);
      expect(apply(tied, changes), order.join()).toEqual(order);
      expect(changes.size, order.join()).toBe(n);
    }
  });

  it("rules left out of the order (the other list of discounts) keep their places; the named ones fill the places they hold", () => {
    // o1 and o2 are discounts on the whole order: a reorder of the discounts on each line names a, b and c only.
    const rules: RankedRule[] = [
      { id: "a", priority: 10 },
      { id: "o1", priority: 20 },
      { id: "b", priority: 30 },
      { id: "o2", priority: 40 },
      { id: "c", priority: 50 },
    ];
    const changes = reorderPriorities(rules, ["c", "a", "b"]);
    expect(changes.has("o1")).toBe(false);
    expect(changes.has("o2")).toBe(false);
    expect(apply(rules, changes)).toEqual(["c", "o1", "a", "o2", "b"]);
  });

  it("with a brand filter the whole list is sent with only the dragged rule moved: that rule alone changes", () => {
    // The list is a, h1, b, h2, c; the filter shows a, b and c, and c is dragged above a.
    const rules: RankedRule[] = [
      { id: "a", priority: 10 },
      { id: "h1", priority: 20 },
      { id: "b", priority: 30 },
      { id: "h2", priority: 40 },
      { id: "c", priority: 50 },
    ];
    const changes = reorderPriorities(rules, ["c", "a", "h1", "b", "h2"]);
    expect([...changes.keys()]).toEqual(["c"]);
    expect(apply(rules, changes)).toEqual(["c", "a", "h1", "b", "h2"]);
  });

  it("a hidden rule keeps its number when changing it would cost no more than changing the shown ones", () => {
    // Swapping a and b around hidden h: renumbering h and a, or b and a, both change two rules; h must not be one.
    const rules: RankedRule[] = [
      { id: "a", priority: 10 },
      { id: "h", priority: 20 },
      { id: "b", priority: 30 },
    ];
    const changes = reorderPriorities(rules, ["b", "a"]);
    expect(changes.has("h")).toBe(false);
    expect(apply(rules, changes)).toEqual(["b", "h", "a"]);
  });

  it("hidden rules keep their places even when every number is the same", () => {
    // Ties go by id, so the list reads a, b, c, d, e; b and d are hidden.
    const rules: RankedRule[] = ["a", "b", "c", "d", "e"].map((id) => ({ id, priority: 50 }));
    const order = ["e", "c", "a"];
    const changes = reorderPriorities(rules, order);
    const after = apply(rules, changes);
    expect(after.indexOf("b")).toBe(1);
    expect(after.indexOf("d")).toBe(3);
    expect(after.filter((id) => order.includes(id))).toEqual(order);
  });

  it("refuses an unknown or repeated rule", () => {
    expect(() => reorderPriorities(spaced, ["a", "x"])).toThrow(RangeError);
    expect(() => reorderPriorities(spaced, ["a", "a"])).toThrow(RangeError);
  });

  it("any permutation of any subset lands in place, hidden rules in theirs", () => {
    let seed = 7;
    const rand = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31), seed % n);
    for (let round = 0; round < 300; round++) {
      const n = 2 + rand(8);
      const rules: RankedRule[] = Array.from({ length: n }, (_, i) => ({ id: `r${i}`, priority: [0, 1, 50, 50, 51, 100, -5][rand(7)]! }));
      const before = sortRules(rules).map((r) => r.id);
      const shown = before.filter(() => rand(3) > 0);
      const order = shown.slice().sort(() => rand(3) - 1);
      const after = apply(rules, reorderPriorities(rules, order));
      expect(after.filter((id) => shown.includes(id))).toEqual(order);
      before.forEach((id, i) => {
        if (!shown.includes(id)) expect(after[i]).toBe(id);
      });
    }
  });
});

describe("lastPriority", () => {
  it("puts a new rule after every rule of its kind", () => {
    expect(lastPriority([10, 70, 20], "discount")).toBe(80);
    expect(lastPriority([], "discount")).toBe(50);
    expect(lastPriority([], "fee")).toBe(100);
  });

  it("goes last whatever number an API caller stored, past the usual range too", () => {
    expect(lastPriority([10, 2_000_000_000], "discount")).toBe(2_000_000_010);
    expect(lastPriority([-5_000_000_000], "fee")).toBe(-4_999_999_990);
    expect(lastPriority([Number.MAX_SAFE_INTEGER - 3], "fee")).toBe(Number.MAX_SAFE_INTEGER);
  });
});

describe("reorderPriorities with numbers past the usual range", () => {
  it("a rule stored past either end keeps its number when it does not move", () => {
    const rules: RankedRule[] = [
      { id: "low", priority: -3_000_000_000 },
      { id: "a", priority: 10 },
      { id: "b", priority: 20 },
      { id: "high", priority: 5_000_000_000 },
    ];
    const changes = reorderPriorities(rules, ["b", "a"]);
    expect(changes.size).toBe(1);
    expect(changes.has("low") || changes.has("high")).toBe(false);
    expect(apply(rules, changes)).toEqual(["low", "b", "a", "high"]);
    // Moved to the end, past the stored high number: placed after it, still a safe integer.
    const last = reorderPriorities(rules, ["low", "b", "high", "a"]);
    expect(apply(rules, last)).toEqual(["low", "b", "high", "a"]);
    expect([...last.values()].every((c) => Number.isSafeInteger(c.to))).toBe(true);
  });
});
