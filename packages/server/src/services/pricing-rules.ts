import { and, desc, eq, isNull, lte, sql } from "drizzle-orm";
import { lastPriority, PricingRuleSchema, reorderPriorities, type PricingRule, type PricingRuleInput } from "@sail/shared";
import { db, tx } from "../db/client.js";
import { pricingRules } from "../db/schema/index.js";
import { AppError } from "../lib/errors.js";

/**
 * The active rule set for a merchant at time `at`: for each rule_key, the newest
 * non-archived version whose effective_from <= at. Deterministic from the
 * table, so scheduled activation needs no worker to be correct; the worker only
 * flips `status` and emits events for the UI.
 */
export async function activeRules(merchantId: string, at: Date): Promise<PricingRule[]> {
  const rows = await tx()<{ body: Record<string, unknown>; version: number; rule_key: string }[]>`
    select distinct on (rule_key) rule_key, version, body
    from pricing_rules
    where merchant_id = ${merchantId} and archived_at is null and effective_from <= ${at.toISOString()}::timestamptz
    order by rule_key, effective_from desc, version desc`;
  return rows.map((r) => PricingRuleSchema.parse({ ...r.body, id: r.rule_key, version: r.version }));
}

/** The rule a manual adjustment came from: the active version, or the newest one once the rule is archived, so its roles still apply to removing it. */
export async function ruleOrLastVersion(merchantId: string, ruleKey: string, at: Date): Promise<PricingRule | null> {
  const active = (await activeRules(merchantId, at)).find((r) => r.id === ruleKey);
  if (active) return active;
  const [last] = await ruleVersions(merchantId, ruleKey);
  return last ? PricingRuleSchema.parse({ ...(last.body as Record<string, unknown>), id: last.ruleKey, version: last.version }) : null;
}

export async function ruleVersions(merchantId: string, ruleKey?: string) {
  const conds = [eq(pricingRules.merchantId, merchantId)];
  if (ruleKey) conds.push(eq(pricingRules.ruleKey, ruleKey));
  return db()
    .select()
    .from(pricingRules)
    .where(and(...conds))
    .orderBy(pricingRules.ruleKey, desc(pricingRules.version));
}

/**
 * Saves of one merchant's rules run one after another: a new version, an archive and a reorder each take this lock
 * first, so a reorder reads the list as the save before it left it, and two reorders cannot interleave.
 */
export async function lockRules(merchantId: string) {
  await tx()`select pg_advisory_xact_lock(hashtextextended(${`pricing_rules:${merchantId}`}, 0))`;
}

const STATUS_ORDER: Record<string, number> = { active: 0, scheduled: 1, superseded: 2, archived: 3 };
type RuleRow = Awaited<ReturnType<typeof ruleVersions>>[number];

/** The version a rule's row shows in the list: the active one, else the newest scheduled, else the newest of the rest (the back office's `groupVersions`). */
function listedVersion(list: RuleRow[]): RuleRow {
  return list.slice().sort((a, b) => STATUS_ORDER[a.status]! - STATUS_ORDER[b.status]! || b.version - a.version)[0]!;
}

/** Each rule that is not archived, with its listed version and its newest version number. */
async function liveRules(merchantId: string) {
  const byKey = new Map<string, RuleRow[]>();
  for (const r of await ruleVersions(merchantId)) byKey.set(r.ruleKey, [...(byKey.get(r.ruleKey) ?? []), r]);
  return [...byKey.entries()]
    .filter(([, list]) => list.some((v) => v.archivedAt === null))
    .map(([key, list]) => {
      const listed = listedVersion(list);
      const body = listed.body as { kind?: string; priority?: number };
      return { key, list, kind: body.kind, priority: body.priority ?? 0, latest: Math.max(...list.map((v) => v.version)) };
    });
}

/**
 * The priority a saved rule takes when the body leaves it out: an existing rule keeps its place, a new one goes after
 * every rule of its kind. The back office never sends one, so a save never undoes a reorder made meanwhile.
 */
export async function placeFor(merchantId: string, ruleKey: string, kind: "fee" | "discount"): Promise<number> {
  await lockRules(merchantId);
  const live = await liveRules(merchantId);
  const self = live.find((r) => r.key === ruleKey);
  if (self) return self.priority;
  return lastPriority(live.filter((r) => r.kind === kind).map((r) => r.priority), kind);
}

/**
 * Puts some of one kind's rules (`order`, all of them or the ones a brand filter shows) in a new order among the
 * places they hold, as the register applies them. `seen` is each rule of the kind with the newest version the person's
 * list had: if any rule was saved, added or archived since, nothing is written and the list must be reloaded.
 *
 * A rule whose place changes gets a new version effective now, a copy of the version in effect with the new priority.
 * A version still scheduled is copied too, at its own time, so it keeps its other changes and takes the new place
 * with it; the scheduled one it copies is superseded. Every rule is written in one transaction, or none.
 */
export async function reorderRules(merchantId: string, input: { kind: "fee" | "discount"; order: string[]; seen: Record<string, number>; created_by: string | null }, now = new Date()) {
  await lockRules(merchantId);
  const live = (await liveRules(merchantId)).filter((r) => r.kind === input.kind);
  const stale = live.length !== Object.keys(input.seen).length || live.some((r) => input.seen[r.key] !== r.latest);
  if (stale) throw AppError.version("These rules were changed by someone else", { kind: input.kind });
  const known = new Set(live.map((r) => r.key));
  const unknown = input.order.find((k) => !known.has(k));
  if (unknown) throw AppError.validation(`order names a rule that is not one of these ${input.kind === "fee" ? "fees" : "discounts"}`, { details: { field: "order", rule_key: unknown } });
  if (new Set(input.order).size !== input.order.length) throw AppError.validation("order names a rule twice", { details: { field: "order" } });

  const changes = reorderPriorities(live.map((r) => ({ id: r.key, priority: r.priority })), input.order);
  const written: Awaited<ReturnType<typeof createRuleVersion>>[] = [];
  for (const [key, { to }] of changes) {
    const rule = live.find((r) => r.key === key)!;
    const kept = rule.list.filter((v) => v.archivedAt === null);
    const inEffect = kept.filter((v) => v.effectiveFrom <= now).sort((a, b) => b.effectiveFrom.getTime() - a.effectiveFrom.getTime() || b.version - a.version)[0];
    const pending = kept.filter((v) => v.effectiveFrom > now && v.status === "scheduled").sort((a, b) => a.effectiveFrom.getTime() - b.effectiveFrom.getTime() || a.version - b.version);
    const withPlace = (v: RuleRow) => ({ ...(v.body as Record<string, unknown>), priority: to }) as unknown as PricingRuleInput;
    if (inEffect) {
      const row = await createRuleVersion(merchantId, { rule_key: key, body: withPlace(inEffect), effective_from: now, note: "Order changed", created_by: input.created_by }, { locked: true, now });
      // A version whose time came but the worker has not marked active yet gives way as well.
      await db()
        .update(pricingRules)
        .set({ status: "superseded" })
        .where(and(eq(pricingRules.merchantId, merchantId), eq(pricingRules.ruleKey, key), eq(pricingRules.status, "scheduled"), lte(pricingRules.effectiveFrom, now), sql`${pricingRules.id} <> ${row.id}`));
      written.push(row);
    }
    for (const v of pending) {
      written.push(await createRuleVersion(merchantId, { rule_key: key, body: withPlace(v), effective_from: v.effectiveFrom, note: v.note ?? "Order changed", created_by: input.created_by }, { locked: true, now }));
      await db().update(pricingRules).set({ status: "superseded" }).where(eq(pricingRules.id, v.id));
    }
  }
  return { changes, written };
}

/**
 * Create a new version of a rule (or the first version of a new rule). Returns the row. `now` is the caller's own
 * instant when it has one (a reorder writes several versions at one time), so a version falling due meanwhile does
 * not count as in effect for one check and not for another.
 */
export async function createRuleVersion(merchantId: string, input: { rule_key: string; body: PricingRuleInput; effective_from: Date; note?: string | null; created_by?: string | null }, opts: { locked?: boolean; now?: Date } = {}) {
  if (!opts.locked) await lockRules(merchantId);
  const now = opts.now ?? new Date();
  const parsed = PricingRuleSchema.parse({ ...input.body, id: input.rule_key, version: 1 });
  const [latest] = await db()
    .select({ version: pricingRules.version, body: pricingRules.body })
    .from(pricingRules)
    .where(and(eq(pricingRules.merchantId, merchantId), eq(pricingRules.ruleKey, input.rule_key)))
    .orderBy(desc(pricingRules.version))
    .limit(1);
  // A discount stays a discount and a fee a fee: an order frozen at its first payment keeps a rule's old terms, and
  // reports and refunds read a rule's adjustments as one kind.
  const was = (latest?.body as { kind?: string } | undefined)?.kind;
  if (was && was !== parsed.kind)
    throw AppError.validation(`This rule is a ${was}; it cannot become a ${parsed.kind}`, { remedy: `Add a new ${parsed.kind} instead.`, details: { field: "body.kind", kind: was } });
  // The register prices with the version that started last. A new version dated before the one already in effect would
  // show as active while the register kept the other, so it is refused. Starting before a version still scheduled is
  // fine: that one takes over at its own time.
  const [live] = await db()
    .select({ effectiveFrom: pricingRules.effectiveFrom })
    .from(pricingRules)
    .where(and(eq(pricingRules.merchantId, merchantId), eq(pricingRules.ruleKey, input.rule_key), isNull(pricingRules.archivedAt), lte(pricingRules.effectiveFrom, now)))
    .orderBy(desc(pricingRules.effectiveFrom))
    .limit(1);
  if (live && input.effective_from < live.effectiveFrom)
    throw AppError.validation("A new version cannot start before the version now in effect", { remedy: "Start it now or later.", details: { field: "effective_from", earliest: live.effectiveFrom.toISOString() } });
  const version = (latest?.version ?? 0) + 1;
  const body = { ...parsed, id: input.rule_key, version };
  const status = input.effective_from.getTime() <= now.getTime() ? "active" : "scheduled";
  const [row] = await db()
    .insert(pricingRules)
    .values({ merchantId, ruleKey: input.rule_key, version, status, effectiveFrom: input.effective_from, body: body as unknown as Record<string, unknown>, note: input.note ?? null, createdBy: input.created_by ?? null })
    .returning();
  if (status === "active") {
    await db()
      .update(pricingRules)
      .set({ status: "superseded" })
      .where(and(eq(pricingRules.merchantId, merchantId), eq(pricingRules.ruleKey, input.rule_key), eq(pricingRules.status, "active"), sql`${pricingRules.version} < ${version}`));
  }
  return row!;
}

export async function archiveRule(merchantId: string, ruleKey: string) {
  await lockRules(merchantId);
  const rows = await db()
    .update(pricingRules)
    .set({ archivedAt: new Date(), status: "archived" })
    .where(and(eq(pricingRules.merchantId, merchantId), eq(pricingRules.ruleKey, ruleKey), isNull(pricingRules.archivedAt)))
    .returning({ id: pricingRules.id });
  if (rows.length === 0) throw AppError.notFound("pricing rule", ruleKey);
  return rows.length;
}

/** Seed a merchant that has no rules yet with a preset's rules (`presetSeedRules`). */
export async function seedRulesForMerchant(merchantId: string, rules: readonly PricingRuleInput[], effectiveFrom = new Date(0)) {
  const [existing] = await db().select({ n: sql<number>`count(*)::int` }).from(pricingRules).where(eq(pricingRules.merchantId, merchantId));
  if (existing && existing.n > 0) return 0;
  for (const rule of rules) {
    const parsed = PricingRuleSchema.parse(rule);
    await db().insert(pricingRules).values({ merchantId, ruleKey: parsed.id, version: 1, status: "active", effectiveFrom, body: { ...parsed, version: 1 } as unknown as Record<string, unknown>, note: "seed", createdBy: "system" });
  }
  return rules.length;
}

/**
 * Worker task: flip scheduled versions whose time has come to active, superseding the previous active version. Returns
 * the activated rows. Each merchant's rules are taken under its rules lock and read again under it, as a save or a
 * reorder does: a reorder that superseded a due version and wrote its own is then never undone by the worker.
 */
export async function activateDueRules(at: Date) {
  const merchants = await tx()<{ merchant_id: string }[]>`
    select distinct merchant_id from pricing_rules
    where status = 'scheduled' and archived_at is null and effective_from <= ${at.toISOString()}::timestamptz
    order by merchant_id`;
  const activated: { id: string; merchant_id: string; rule_key: string; version: number }[] = [];
  for (const { merchant_id } of merchants) {
    await lockRules(merchant_id);
    const due = await tx()<{ id: string; merchant_id: string; rule_key: string; version: number }[]>`
      select id, merchant_id, rule_key, version from pricing_rules
      where merchant_id = ${merchant_id} and status = 'scheduled' and archived_at is null and effective_from <= ${at.toISOString()}::timestamptz
      order by effective_from asc`;
    for (const r of due) {
      // Whichever version was active gives way, newer number or not: start times decide, as they do for activeRules.
      await tx()`update pricing_rules set status = 'superseded' where merchant_id = ${r.merchant_id} and rule_key = ${r.rule_key} and status = 'active' and id <> ${r.id}`;
      await tx()`update pricing_rules set status = 'active' where id = ${r.id}`;
    }
    activated.push(...due);
  }
  return activated;
}

export { lte };
