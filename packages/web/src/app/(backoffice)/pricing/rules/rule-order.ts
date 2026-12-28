import type { PricingRuleVersion } from "@/lib/api/types";
import { bodyOf, type RuleBody } from "./rule-form";

export type RuleRow = { rule_key: string; current: PricingRuleVersion; versions: PricingRuleVersion[]; body: RuleBody };

const STATUS_ORDER: Record<PricingRuleVersion["status"], number> = { active: 0, scheduled: 1, superseded: 2, archived: 3 };

/**
 * One row per rule key: the active version if there is one, else the newest scheduled, else the newest of the rest.
 * Fees first, then each kind in the order the register applies them: by priority, then by key, as `sortRules` does.
 */
export function groupVersions(versions: PricingRuleVersion[]): RuleRow[] {
  const byKey = new Map<string, PricingRuleVersion[]>();
  for (const v of versions) byKey.set(v.rule_key, [...(byKey.get(v.rule_key) ?? []), v]);
  return Array.from(byKey.entries())
    .map(([rule_key, list]) => {
      const sorted = list.slice().sort((a, b) => b.version - a.version);
      const current = sorted.slice().sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || b.version - a.version)[0]!;
      return { rule_key, current, versions: sorted, body: bodyOf(current) };
    })
    .sort((a, b) => (a.body.kind === b.body.kind ? (a.body.priority ?? 0) - (b.body.priority ?? 0) || (a.rule_key < b.rule_key ? -1 : a.rule_key > b.rule_key ? 1 : 0) : a.body.kind === "fee" ? -1 : 1));
}

/** Whether a rule can apply at a brand's outlets: it names no brand, or names this one. */
export function appliesToBrand(row: RuleRow, brandId: string | null): boolean {
  const brands = row.body.conditions?.brand_ids ?? [];
  return brandId === null || brands.length === 0 || brands.includes(brandId);
}

/**
 * The order to send after a drag: the shown rules of the moved row's kind (archived ones left out), with the row
 * moved before or after the target. The register puts them in the places they hold, so rules not shown keep theirs.
 */
export function movedOrder(shown: RuleRow[], moved: string, target: string, position: "before" | "after"): string[] {
  const keys = shown.filter((r) => r.current.status !== "archived").map((r) => r.rule_key).filter((k) => k !== moved);
  const at = keys.indexOf(target);
  if (at < 0 || moved === target) return shown.filter((r) => r.current.status !== "archived").map((r) => r.rule_key);
  keys.splice(position === "before" ? at : at + 1, 0, moved);
  return keys;
}

/** Each rule of a kind that is not archived, with the newest version this list has read: the register refuses a reorder made on an older list. */
export function seenVersions(versions: PricingRuleVersion[], kind: "fee" | "discount"): Record<string, number> {
  const seen: Record<string, number> = {};
  for (const r of groupVersions(versions)) {
    if (r.body.kind !== kind || r.versions.every((v) => v.archived)) continue;
    seen[r.rule_key] = Math.max(...r.versions.map((v) => v.version));
  }
  return seen;
}

/** The list with `order` (some of its keys) put in the places those rows hold: what the register will make of a drop. */
export function withPending(list: RuleRow[], order: string[]): RuleRow[] {
  const at = new Set(order);
  const slots = list.map((r, i) => (at.has(r.rule_key) ? i : -1)).filter((i) => i >= 0);
  const out = list.slice();
  order.forEach((k, i) => {
    const r = list.find((x) => x.rule_key === k);
    if (r && slots[i] !== undefined) out[slots[i]!] = r;
  });
  return out;
}
