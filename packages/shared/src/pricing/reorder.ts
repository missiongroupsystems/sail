import { sortRules } from "./engine.js";

/** The lowest and highest priority a reorder hands out, unless a stored rule is already beyond them (an API caller's). */
export const PRIORITY_MIN = -1_000_000_000;
export const PRIORITY_MAX = 1_000_000_000;
/** The gap a reorder leaves between numbers it chooses freely, so a later move usually fits between two rules. */
export const PRIORITY_STEP = 10;

export type RankedRule = { id: string; priority: number };

/**
 * New priorities that put `order` (some of `rules`' ids, in the order wanted) into the places those rules hold now,
 * in the register's own order (`sortRules`: priority, then id). Every rule not in `order` keeps its place, and its
 * number too whenever that is possible. As few rules as possible change: a rule moved past others usually takes a
 * number between its new neighbours, and only that rule changes. Returns the rules whose priority changes, old to new.
 */
export function reorderPriorities(rules: readonly RankedRule[], order: readonly string[]): Map<string, { from: number; to: number }> {
  const sorted = sortRules(rules);
  const byId = new Map(sorted.map((r) => [r.id, r]));
  const moving = new Set(order);
  if (moving.size !== order.length) throw new RangeError("a rule is named twice");
  for (const id of order) if (!byId.has(id)) throw new RangeError(`unknown rule ${id}`);

  // The wanted order of the whole list: the named rules fill, in their new order, the places they held.
  let next = 0;
  const target = sorted.map((r) => (moving.has(r.id) ? byId.get(order[next++]!)! : r));
  const n = target.length;
  const p = target.map((r) => r.priority);
  // The range numbers are chosen in: the usual one, widened to any stored number beyond it, so such a rule can keep its
  // number and nothing handed out is past the furthest number already stored (every one is a safe integer).
  const floor = Math.min(PRIORITY_MIN, ...p);
  const ceiling = Math.max(PRIORITY_MAX, ...p);

  // Keep the heaviest set of rules at their numbers such that the numbers left between them can be filled: a rule not
  // in `order` weighs more than all the named ones together, so it changes only when nothing else works.
  const weight = target.map((r) => (moving.has(r.id) ? 1 : n + 1));
  const fits = (i: number, j: number) => {
    const between = j - i - 1;
    if (between === 0) return p[i]! < p[j]! || (p[i] === p[j] && target[i]!.id < target[j]!.id);
    return p[j]! - p[i]! - 1 >= between;
  };
  const best: number[] = [];
  const prev: number[] = [];
  for (let j = 0; j < n; j++) {
    best[j] = p[j]! - floor >= j ? weight[j]! : -Infinity;
    prev[j] = -1;
    for (let i = 0; i < j; i++) {
      if (best[i]! === -Infinity || !fits(i, j)) continue;
      if (best[i]! + weight[j]! > best[j]!) {
        best[j] = best[i]! + weight[j]!;
        prev[j] = i;
      }
    }
  }
  let last = -1;
  let total = 0;
  for (let j = 0; j < n; j++) if (best[j]! > total && ceiling - p[j]! >= n - 1 - j) [last, total] = [j, best[j]!];
  const kept = new Set<number>();
  for (let j = last; j >= 0; j = prev[j]!) kept.add(j);

  // Number the rules between two kept ones: spread inside a closed gap, a step apart past either end.
  const value = p.slice();
  const fill = (from: number, to: number) => {
    const m = to - from - 1;
    if (m <= 0) return;
    const lo = from >= 0 ? p[from]! : null;
    const hi = to < n ? p[to]! : null;
    for (let t = 1; t <= m; t++) {
      const at = from + t;
      if (lo !== null && hi !== null) value[at] = lo + Math.floor(((hi - lo) * t) / (m + 1));
      else if (hi !== null) value[at] = hi - (hi - PRIORITY_STEP * m >= floor ? PRIORITY_STEP : 1) * (m + 1 - t);
      else if (lo !== null) value[at] = lo + (lo + PRIORITY_STEP * m <= ceiling ? PRIORITY_STEP : 1) * t;
      else value[at] = PRIORITY_STEP * t;
    }
  };
  let from = -1;
  for (const k of [...kept].sort((a, b) => a - b)) {
    fill(from, k);
    from = k;
  }
  fill(from, n);

  const changes = new Map<string, { from: number; to: number }>();
  target.forEach((r, i) => {
    if (value[i] !== r.priority) changes.set(r.id, { from: r.priority, to: value[i]! });
  });
  const check = sortRules(target.map((r, i) => ({ id: r.id, priority: value[i]! })));
  if (check.some((r, i) => r.id !== target[i]!.id)) throw new Error("reorder did not produce the wanted order");
  return changes;
}

/**
 * The priority a new rule takes: after every rule of its kind, or the kind's usual number when it is the first. Past
 * the usual range when a stored rule is already there; only a rule at the largest safe integer cannot be passed.
 */
export function lastPriority(priorities: readonly number[], kind: "fee" | "discount"): number {
  if (priorities.length === 0) return kind === "fee" ? 100 : 50;
  const max = Math.max(...priorities);
  return Math.min(Number.MAX_SAFE_INTEGER, max + PRIORITY_STEP);
}
