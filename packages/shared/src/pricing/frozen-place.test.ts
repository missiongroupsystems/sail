import { describe, expect, it } from "vitest";
import { freezeFrom, price } from "./engine.js";
import { atFrozenPlace, type StoredRuleVersion } from "./frozen-place.js";
import { reorderPriorities } from "./reorder.js";
import { PricingRuleSchema, ruleLevel, type PricingLineInput, type PricingRule, type PricingRuleInput } from "./schemas.js";
import { SG_TAX_RATES } from "./reference/dsl.js";

const T0 = new Date("2026-11-01T09:00:00.000Z");
const FROZEN_AT = new Date("2026-11-04T12:00:00.000Z");
const minutes = (n: number) => new Date(FROZEN_AT.getTime() + n * 60_000);
const ctx = { tax_mode: "exclusive" as const, tax_rounding: "per_line" as const, tax_rates: SG_TAX_RATES, now: FROZEN_AT.toISOString() };

/** A small seeded random source (mulberry32), so every case is the same on every run. */
function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1));
  const pick = <T,>(xs: readonly T[]): T => xs[int(0, xs.length - 1)]!;
  const shuffle = <T,>(xs: readonly T[]): T[] => {
    const out = xs.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = int(0, i);
      [out[i], out[j]] = [out[j]!, out[i]!];
    }
    return out;
  };
  return { next, int, pick, shuffle };
}
type Rng = ReturnType<typeof rng>;

/** A random rule: line or order discounts, exclusive or stackable, some with a minimum spend; or a fee. Places are crowded so ties and packed numbers come up. */
function randomRule(r: Rng, id: string): PricingRuleInput {
  const priority = r.next() < 0.5 ? r.int(0, 6) : r.int(0, 10) * 10;
  const minSpend = r.next() < 0.35 ? { min_spend: { amount: r.int(0, 12) * 500, basis: r.pick(["order", "scoped"] as const) } } : {};
  if (r.next() < 0.25) {
    const fixed = r.next() < 0.5;
    return { id, kind: "fee", name: `Fee ${id}`, calc: fixed ? "fixed_per_order" : "percent", value: { type: "fixed", amount: fixed ? r.int(1, 8) * 100 : r.int(1, 15) * 100 }, scope: { type: "all" }, application: "auto", report_class: "packaging_fee", tax_class_id: r.pick(["standard", null]), priority, conditions: minSpend };
  }
  const calc = r.pick(["percent", "percent", "fixed_per_unit", "fixed_per_order"] as const);
  const level = calc === "percent" ? r.pick(["line", "order"] as const) : calc === "fixed_per_unit" ? "line" : "order";
  const amount = calc === "percent" ? r.int(1, 30) * 100 : r.int(1, 10) * 100;
  const scope = r.next() < 0.7 ? { type: "all" as const } : { type: "tags" as const, tags: [r.pick(["food", "drink"])] };
  return { id, kind: "discount", name: `Discount ${id}`, calc, level, value: { type: "fixed", amount }, scope, application: "auto", report_class: "promo", stacking: r.next() < 0.4 ? "exclusive" : "stackable", priority, conditions: minSpend };
}

/**
 * The rules a frozen order prices with, as `repriceOrder` builds them: a rule with a frozen result takes the version it
 * was frozen under (its stored snapshot, place included); every other rule `atFrozenPlace`.
 */
function frozenOrderRules(current: readonly PricingRule[], versions: ReadonlyMap<string, StoredRuleVersion[]>, frozenVersion: ReadonlyMap<string, number>): PricingRule[] {
  return current.map((rule) => {
    const v = frozenVersion.get(rule.id);
    if (v !== undefined) return versions.get(rule.id)!.find((x) => x.version === v)!.body;
    return atFrozenPlace(rule, versions.get(rule.id) ?? [], FROZEN_AT);
  });
}

describe("a reorder after the first payment never changes the order (property)", () => {
  it("400 random rule sets, frozen at a payment and then reordered at random, price the order exactly as before", () => {
    let changedSome = 0;
    for (let seed = 1; seed <= 400; seed++) {
      const r = rng(seed);
      const ids = Array.from({ length: r.int(2, 7) }, (_, i) => `r${i}`);
      const lines: PricingLineInput[] = Array.from({ length: r.int(1, 4) }, (_, i) => ({ line_id: `l${i}`, product_id: `p${i}`, tax_class_id: "standard", quantity: r.int(1, 3), prices: { base: r.int(2, 60) * 100 }, tags: [r.pick(["food", "drink"])] }));
      const order = { order_type: "dine_in" as const, channel: "pos" as const, outlet_id: "o", brand_id: "b", lines };

      // Every rule's first version is in effect well before the payment.
      const versions = new Map<string, StoredRuleVersion[]>();
      for (const id of ids) versions.set(id, [{ version: 1, effective_from: T0, archived_at: null, body: PricingRuleSchema.parse(randomRule(r, id)) }]);
      const current = () => ids.map((id) => versions.get(id)!.reduce((a, b) => (b.version > a.version ? b : a)).body);

      // The first payment: price live, freeze the freezable results.
      const live = price(order, current(), ctx);
      const frozenAdjustments = freezeFrom(live, current());
      const frozenVersion = new Map(frozenAdjustments.map((f) => [f.rule_id, f.rule_version]));
      const frozenCtx = { ...ctx, frozen: { frozen_at: FROZEN_AT.toISOString(), adjustments: frozenAdjustments } };
      const before = price(order, frozenOrderRules(current(), versions, frozenVersion), frozenCtx);

      // Reorders, as the server makes them: some rules of one kind (or one list of discounts) in a new order, each rule
      // whose place changes gets a new version, a copy with the new priority, effective at the reorder.
      const steps = r.int(1, 4);
      for (let s = 1; s <= steps; s++) {
        const kind = r.pick(["discount", "discount", "fee"] as const);
        const ofKind = current().filter((x) => x.kind === kind);
        if (ofKind.length === 0) continue;
        const named = r.next() < 0.5 ? ofKind : ofKind.filter((x) => kind === "fee" || ruleLevel(x) === r.pick(["line", "order"] as const));
        const order = r.shuffle(named.map((x) => x.id)).slice(0, r.next() < 0.7 ? named.length : r.int(0, named.length));
        const changes = reorderPriorities(
          ofKind.map((x) => ({ id: x.id, priority: x.priority })),
          order,
        );
        for (const [id, { to }] of changes) {
          const list = versions.get(id)!;
          const latest = list.reduce((a, b) => (b.version > a.version ? b : a));
          list.push({ version: latest.version + 1, effective_from: minutes(s), archived_at: null, body: { ...latest.body, priority: to, version: latest.version + 1 } });
          changedSome++;
        }
      }

      const after = price(order, frozenOrderRules(current(), versions, frozenVersion), frozenCtx);
      expect(after, `seed ${seed}`).toEqual(before);
    }
    // The cases do move rules: most of them renumber something.
    expect(changedSome).toBeGreaterThan(400);
  });
});

describe("atFrozenPlace", () => {
  const rule = (version: number, priority: number, extra: Partial<PricingRuleInput> = {}) =>
    PricingRuleSchema.parse({ id: "e", version, kind: "discount", name: "Ten pct", calc: "percent", value: { type: "fixed", amount: 1000 }, scope: { type: "all" }, application: "auto", report_class: "promo", priority, ...extra });
  const v = (version: number, at: Date, priority: number, extra: Partial<PricingRuleInput> = {}): StoredRuleVersion => ({ version, effective_from: at, archived_at: null, body: rule(version, priority, extra) });

  it("a rule moved after the payment runs at its place then, under the version it had then", () => {
    const versions = [v(1, T0, 50), v(2, minutes(5), 70), v(3, minutes(9), 5)];
    expect(atFrozenPlace(versions[2]!.body, versions, FROZEN_AT)).toEqual(rule(1, 50));
  });

  it("an edit after the payment applies, at the place it had then; a move after the edit changes neither", () => {
    const versions = [v(1, T0, 50), v(2, minutes(5), 50, { value: { type: "fixed", amount: 2000 } }), v(3, minutes(9), 5, { value: { type: "fixed", amount: 2000 } })];
    expect(atFrozenPlace(versions[1]!.body, versions.slice(0, 2), FROZEN_AT)).toEqual(rule(2, 50, { value: { type: "fixed", amount: 2000 } }));
    expect(atFrozenPlace(versions[2]!.body, versions, FROZEN_AT)).toEqual(rule(2, 50, { value: { type: "fixed", amount: 2000 } }));
  });

  it("a rule that started after the payment runs at the place of its first version", () => {
    const versions = [v(1, minutes(2), 80), v(2, minutes(5), 7)];
    expect(atFrozenPlace(versions[1]!.body, versions, FROZEN_AT)).toEqual(rule(1, 80));
  });

  it("a version archived only after the payment was still in effect then", () => {
    const versions = [{ ...v(1, T0, 40), archived_at: minutes(1) }, v(2, minutes(3), 90)];
    expect(atFrozenPlace(versions[1]!.body, versions, FROZEN_AT).priority).toBe(40);
  });

  it("with no stored versions the rule is as it is", () => {
    expect(atFrozenPlace(rule(4, 12), [], FROZEN_AT)).toEqual(rule(4, 12));
  });
});
