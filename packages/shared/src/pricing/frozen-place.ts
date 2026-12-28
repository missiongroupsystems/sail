import type { PricingRule } from "./schemas.js";

/** A stored version of a rule (every one is kept): its number, when it starts, when it was archived, its body. */
export type StoredRuleVersion = { version: number; effective_from: Date; archived_at: Date | null; body: PricingRule };

/** A rule's terms apart from its place and its version number, in one string whatever the order of its keys. */
function terms(rule: PricingRule): string {
  const { priority: _p, version: _v, ...rest } = rule;
  const canon = (x: unknown): unknown =>
    Array.isArray(x) ? x.map(canon) : x && typeof x === "object" ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, canon((x as Record<string, unknown>)[k])])) : x;
  return JSON.stringify(canon(rest));
}

/**
 * A rule with no frozen result, as it prices an order whose pricing froze at `frozenAt` (its first payment). A reorder
 * writes new versions that differ only in priority, so the order takes neither from them:
 *
 * - **Place**: the priority of the version that was in effect at `frozenAt` (the newest by start, then by number, as
 *   `activeRules` picks), or, for a rule that started after it, of its first version. No later version moves it.
 * - **Terms**: the rule's current ones, so an edit made since still applies to the unpaid lines. They are numbered with
 *   the first version since the one above that has the same terms, so a version that only moved the rule leaves the
 *   order's adjustment row (its version, and so its id) as it was.
 *
 * `versions` are the rule's stored versions; with none, the rule is returned as it is.
 */
export function atFrozenPlace(rule: PricingRule, versions: readonly StoredRuleVersion[], frozenAt: Date): PricingRule {
  const t = frozenAt.getTime();
  const known = versions.filter((v) => v.archived_at === null || v.archived_at.getTime() > t);
  const inEffect = known
    .filter((v) => v.effective_from.getTime() <= t)
    .sort((a, b) => b.effective_from.getTime() - a.effective_from.getTime() || b.version - a.version)[0];
  const base = inEffect ?? known.slice().sort((a, b) => a.version - b.version)[0];
  if (!base) return rule;
  const now = terms(rule);
  const same = known.filter((v) => v.version >= base.version && v.version <= rule.version && terms(v.body) === now).sort((a, b) => a.version - b.version)[0];
  return { ...rule, priority: base.body.priority, version: same?.version ?? rule.version };
}
