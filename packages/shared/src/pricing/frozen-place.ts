import type { PricingRule } from "./schemas.js";

/** A stored version of a rule (every one is kept): its number, when it starts, when it was archived, when it was written, its body. */
export type StoredRuleVersion = { version: number; effective_from: Date; archived_at: Date | null; created_at: Date; body: PricingRule };

/** A rule's place at an order's first payment, stored with the order for every rule that priced the payment. */
export type FrozenRulePlace = { rule_id: string; priority: number; version: number };

/** The places to store at the first payment: one for each rule of the set that priced it. */
export function frozenPlacesOf(rules: readonly PricingRule[]): FrozenRulePlace[] {
  return rules.map((r) => ({ rule_id: r.id, priority: r.priority, version: r.version }));
}

/** A rule's terms apart from its place and its version number, in one string whatever the order of its keys. */
function terms(rule: PricingRule): string {
  const { priority: _p, version: _v, ...rest } = rule;
  const canon = (x: unknown): unknown =>
    Array.isArray(x) ? x.map(canon) : x && typeof x === "object" ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, canon((x as Record<string, unknown>)[k])])) : x;
  return JSON.stringify(canon(rest));
}

/**
 * The version number a rule's adjustment row takes: the first version from `from` on that has the rule's current terms,
 * so a version that only moved the rule leaves the row (its version, and so its id) as it was; an edit gives it the
 * edit's version.
 */
function sameTermsVersion(rule: PricingRule, versions: readonly StoredRuleVersion[], from: number): number {
  const now = terms(rule);
  return versions.filter((v) => v.version >= from && v.version <= rule.version && terms(v.body) === now).sort((a, b) => a.version - b.version)[0]?.version ?? rule.version;
}

/** The versions that still stood at `t`: an archive at or before then ends a rule (a rule key made again later starts anew). */
function standingAt(versions: readonly StoredRuleVersion[], t: number): StoredRuleVersion[] {
  return versions.filter((v) => v.archived_at === null || v.archived_at.getTime() > t);
}

/** Of the versions written by `t`, the newest; else the first version. */
function writtenBy(versions: readonly StoredRuleVersion[], t: number): StoredRuleVersion | undefined {
  const byNumber = versions.slice().sort((a, b) => a.version - b.version);
  return byNumber.filter((v) => v.created_at.getTime() <= t).at(-1) ?? byNumber[0];
}

/**
 * A rule with no frozen result, as it prices an order whose places were stored at its first payment (at `frozenAt`).
 * The rule keeps its current terms, so an edit made since still reaches the unpaid lines, and runs at:
 *
 * - **a rule that priced the payment** (`place` given): the stored priority. No version written since moves it.
 * - **any other rule** (written, or first in effect, after the payment): the priority of its newest version written by
 *   then, else of its first version, of the versions not archived by then (a rule key archived before the payment and
 *   made again after it is a new rule). A version written after the payment does not move it; a version written before
 *   the payment but committed after it (a save or a reorder still in flight when the payment was taken) can, once: it
 *   is not in the stored places, and its write time is before the payment.
 *
 * Its row keeps the version it had while the terms are the same (`sameTermsVersion`). `versions` are the rule's stored
 * versions; they are needed only when the rule has a version other than the stored one.
 */
export function atStoredPlace(rule: PricingRule, place: FrozenRulePlace | undefined, versions: readonly StoredRuleVersion[], frozenAt: Date): PricingRule {
  if (place) return { ...rule, priority: place.priority, version: place.version === rule.version ? rule.version : sameTermsVersion(rule, versions, place.version) };
  const t = frozenAt.getTime();
  const known = standingAt(versions, t);
  const base = writtenBy(known, t);
  if (!base) return rule;
  return { ...rule, priority: base.body.priority, version: sameTermsVersion(rule, known, base.version) };
}

/**
 * For an order frozen before the places were stored (`frozen_rule_places` null) only: a rule with no frozen result runs
 * at a place worked out from its versions' times. It holds for a reorder or a save made after the payment, but not for
 * a version dated before the payment and written after it (a reorder that committed late, or a back-dated save):
 * `atStoredPlace` has no such gap.
 *
 * - **Place**: the priority of the version that was in effect at `frozenAt` (the newest by start, then by number, as
 *   `activeRules` picks); for a rule not in effect then, of its newest version written by then, else its first.
 * - **Terms**: the rule's current ones, numbered as `sameTermsVersion` does from that version.
 *
 * `versions` are the rule's stored versions; with none, the rule is returned as it is.
 */
export function atFrozenPlace(rule: PricingRule, versions: readonly StoredRuleVersion[], frozenAt: Date): PricingRule {
  const t = frozenAt.getTime();
  const known = standingAt(versions, t);
  const inEffect = known
    .filter((v) => v.effective_from.getTime() <= t)
    .sort((a, b) => b.effective_from.getTime() - a.effective_from.getTime() || b.version - a.version)[0];
  const base = inEffect ?? writtenBy(known, t);
  if (!base) return rule;
  return { ...rule, priority: base.body.priority, version: sameTermsVersion(rule, known, base.version) };
}
