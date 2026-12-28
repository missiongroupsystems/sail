import { ruleLevel, type PricingRule } from "@sail/shared";
import type { PricingRuleVersion } from "@/lib/api/types";
import { bodyOf, type RuleBody } from "./rule-form";

export type RuleRow = { rule_key: string; current: PricingRuleVersion; versions: PricingRuleVersion[]; body: RuleBody };

/**
 * The lists the register applies one after another: discounts on each line, then discounts on the whole order, then
 * fees. Priority orders rules only inside one of them, so a rule can only be moved within its own list.
 */
export type RuleList = "line" | "order" | "fee";

/** A rule's list, by the register's own `ruleLevel`, so this list cannot drift from the order it applies rules in. */
export function listOf(body: RuleBody): RuleList {
  return body.kind === "fee" ? "fee" : ruleLevel(body as unknown as PricingRule);
}

const LIST_ORDER: Record<RuleList, number> = { fee: 0, line: 1, order: 2 };
const STATUS_ORDER: Record<PricingRuleVersion["status"], number> = { active: 0, scheduled: 1, superseded: 2, archived: 3 };
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const archived = (r: RuleRow) => r.current.status === "archived";

/**
 * One row per rule key: the active version if there is one, else the newest scheduled, else the newest of the rest.
 * Fees first, then discounts on each line, then on the whole order; each list in the order the register applies it
 * (priority, then key, as `sortRules` does), with archived rules, which apply nowhere, after it.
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
    .sort((a, b) => LIST_ORDER[listOf(a.body)] - LIST_ORDER[listOf(b.body)] || Number(archived(a)) - Number(archived(b)) || (a.body.priority ?? 0) - (b.body.priority ?? 0) || cmp(a.rule_key, b.rule_key));
}

/** Whether a rule can apply at a brand's outlets: it names no brand, or names this one. */
export function appliesToBrand(row: RuleRow, brandId: string | null): boolean {
  const brands = row.body.conditions?.brand_ids ?? [];
  return brandId === null || brands.length === 0 || brands.includes(brandId);
}

/**
 * The order to send after a drag: every rule of the list that is not archived, shown or not (a brand filter hides
 * some), with only the dragged rule moved, to just before or after the row it was dropped on. Every other rule keeps
 * its place relative to the rest, so a drag never moves a rule the person did not touch past a hidden one.
 */
export function movedOrder(list: RuleRow[], moved: string, target: string, position: "before" | "after"): string[] {
  const live = list.filter((r) => !archived(r)).map((r) => r.rule_key);
  if (moved === target || !live.includes(moved) || !live.includes(target)) return live;
  const keys = live.filter((k) => k !== moved);
  const at = keys.indexOf(target);
  keys.splice(position === "before" ? at : at + 1, 0, moved);
  return keys;
}

/**
 * What a drop sends: the kind, and the new order of the dragged rule's whole list, worked out from every version read
 * (not only the rows a brand filter shows). Null when the drop changes nothing.
 */
export function orderAfterDrop(versions: PricingRuleVersion[], moved: string, target: string, position: "before" | "after"): { kind: "fee" | "discount"; list: RuleList; order: string[] } | null {
  const rows = groupVersions(versions);
  const row = rows.find((r) => r.rule_key === moved);
  if (!row) return null;
  const list = listOf(row.body);
  const all = rows.filter((r) => listOf(r.body) === list);
  const order = movedOrder(all, moved, target, position);
  const now = all.filter((r) => !archived(r)).map((r) => r.rule_key);
  return order.join("\n") === now.join("\n") ? null : { kind: row.body.kind, list, order };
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

/** The shown rows as they will read once `order` (the whole list's new order) is saved: the rules not archived take it, archived rows stay. */
export function withPending(shown: RuleRow[], order: string[]): RuleRow[] {
  const rank = new Map(order.map((k, i) => [k, i]));
  const moving = shown.filter((r) => rank.has(r.rule_key)).sort((a, b) => rank.get(a.rule_key)! - rank.get(b.rule_key)!);
  let next = 0;
  return shown.map((r) => (rank.has(r.rule_key) ? moving[next++]! : r));
}
