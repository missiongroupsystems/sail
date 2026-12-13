import type { OpenAPIHono } from "@hono/zod-openapi";
import { and, asc, desc, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { foldQuery, operation, PERMISSIONS, phoneSearchDigits, registerOperations, roleAtLeast, toE164 } from "@sail/shared";
import { aboveCeiling } from "../services/agents.js";
import { principalRole } from "../auth/principal.js";
import { db } from "../db/client.js";
import { customerGroupMembers, customerGroups, customers, merchantSettings } from "../db/schema/index.js";
import { AppError } from "../lib/errors.js";
import type { AppEnv } from "../lib/context.js";
import { dataResponse, defineOp, errorResponses, jsonBody, jsonResponse, listResponse, mutationResponse, z, untrusted } from "../lib/openapi.js";
import { appendEvent } from "../lib/events.js";
import { recordAudit } from "../lib/audit.js";
import { foldedLike } from "../lib/search.js";
import { compact, defineCrud } from "../lib/crud.js";

registerOperations({
  "customers.find": { op: "customers.find", summary: "Find customers", description: "By any 3 or more digits of the mobile (with or without \"+\", spaces or the country code) or by any part of the name. Archived customers only with include_archived, which needs the role that may archive and restore one (customers.upsert). Names that start with the query come first. Not available to agents: they cannot read customer contact details.", tier: "T0", minRole: "server", overrideAllowed: false, reasonRequired: false, dryRun: false, principals: ["staff"], emits: [], mcp: { expose: false, toolsets: [] } },
  "customers.get": { op: "customers.get", summary: "Get a customer with their groups", description: "Not available to agents: they cannot read customer contact details.", tier: "T0", minRole: "server", overrideAllowed: false, reasonRequired: false, dryRun: false, principals: ["staff"], emits: [], mcp: { expose: false, toolsets: [] } },
  "customers.upsert": { op: "customers.upsert", summary: "Create or update a customer", description: "Mobile is unique per merchant. Consent changes are evented. Not available to agents.", tier: "T1", minRole: "cashier", overrideAllowed: false, reasonRequired: false, dryRun: false, principals: ["staff"], emits: ["customer.upserted"], mcp: { expose: false, toolsets: [] } },
  "customer_groups.set_members": { op: "customer_groups.set_members", summary: "Add or remove customers from a group", description: "Changes pricing eligibility, so it is a configuration change and is evented.", tier: "T3", minRole: "manager", overrideAllowed: false, reasonRequired: false, dryRun: false, principals: ["staff", "agent"], emits: ["customer_group.members_changed"], mcp: { expose: false, toolsets: [] } },
});

export const CustomerSchema = z.object({ id: z.string(), name: z.string(), mobile: z.string().nullable(), email: z.string().nullable(), marketing_consent: z.boolean(), notes: untrusted(z.string().nullable()), group_ids: z.array(z.string()), legacy_id: z.string().nullable(), archived: z.boolean() });
const CustomerUpsert = z.object({ id: z.uuid().optional(), name: untrusted(z.string().trim().min(1), "name@customers", "customer_name"), mobile: untrusted(z.string().min(3).nullable().optional(), "mobile@customers"), email: z.string().email().nullable().optional(), marketing_consent: z.boolean().optional(), notes: untrusted(z.string().nullable().optional()), legacy_id: z.string().nullable().optional(), group_ids: z.array(z.uuid()).optional(), archived: z.boolean().optional() });

async function toCustomer(rows: (typeof customers.$inferSelect)[]) {
  const ids = rows.map((r) => r.id);
  const members = ids.length ? await db().select().from(customerGroupMembers).where(inArray(customerGroupMembers.customerId, ids)) : [];
  return rows.map((r) => ({ id: r.id, name: r.name, mobile: r.mobile, email: r.email, marketing_consent: r.marketingConsent, notes: r.notes, group_ids: members.filter((m) => m.customerId === r.id).map((m) => m.groupId), legacy_id: r.legacyId, archived: r.archivedAt != null }));
}

/** The merchant's locale, whose region is the default country of a mobile typed without one. */
export async function merchantLocale(merchantId: string): Promise<string | null> {
  const [m] = await db().select({ locale: merchantSettings.locale }).from(merchantSettings).where(eq(merchantSettings.merchantId, merchantId)).limit(1);
  return m?.locale ?? null;
}

/**
 * Before a write keyed on a normalised mobile, give an older row with the same number (stored as typed, without its
 * country code) the normalised form, so the write updates that customer instead of adding a second one.
 */
export async function adoptLegacyMobile(merchantId: string, e164: string, locale: string | null) {
  if (!e164.startsWith("+")) return;
  const [exact] = await db().select({ id: customers.id }).from(customers).where(and(eq(customers.merchantId, merchantId), eq(customers.mobile, e164))).limit(1);
  if (exact) return;
  const digits = e164.slice(1);
  const national = phoneSearchDigits(e164, locale).filter((d) => d !== digits);
  const candidates = [digits, ...national, ...national.map((d) => `0${d}`)];
  const [legacy] = await db().select({ id: customers.id }).from(customers).where(and(eq(customers.merchantId, merchantId), sql`regexp_replace(coalesce(${customers.mobile}, ''), '[^0-9]', '', 'g') in (${sql.join(candidates.map((d) => sql`${d}`), sql`, `)})`)).limit(1);
  if (legacy) await db().update(customers).set({ mobile: e164, updatedAt: new Date() }).where(eq(customers.id, legacy.id));
}

export function customerRoutes(app: OpenAPIHono<AppEnv>) {
  defineOp(app, { op: "customers.find", method: "get", path: "/v1/customers", tags: ["customers"], request: { query: z.object({ mobile: z.string().optional(), q: z.string().optional().describe("Any part of the name, or 3 or more digits of the mobile. Accents and case are ignored in the name."), group_id: z.uuid().optional(), include_archived: z.enum(["true", "false"]).optional(), limit: z.coerce.number().int().min(1).max(200).default(50) }) }, responses: { 200: jsonResponse(listResponse(CustomerSchema)), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const q = c.req.valid("query");
    const conds: SQL[] = [eq(customers.merchantId, p.merchantId)];
    // An archived customer is found only when asked for (the back office's Show archived), so it can be restored, and
    // only by a role that may archive and restore one (customers.upsert): their contact details stay out of other lists.
    if (q.include_archived === "true") {
      const archiveRole = PERMISSIONS["customers.upsert"].minRole;
      const role = principalRole(p);
      if (!(role && roleAtLeast(role, archiveRole))) throw AppError.permission(archiveRole, false, "customers.upsert");
    } else conds.push(isNull(customers.archivedAt));
    // A mobile matches on any 3 or more of its digits, typed with or without "+", spaces or the country code.
    const locale = q.mobile || q.q ? await merchantLocale(p.merchantId) : null;
    const byDigits = (typed: string) => {
      const variants = phoneSearchDigits(typed, locale);
      return variants.length ? or(...variants.map((d) => sql`regexp_replace(coalesce(${customers.mobile}, ''), '[^0-9]', '', 'g') like ${`%${d}%`}`)) : undefined;
    };
    if (q.mobile) conds.push(byDigits(q.mobile) ?? sql`false`);
    // Only spaces, or only accent marks, is no search.
    const folded = foldQuery(q.q ?? "");
    if (q.q && folded) {
      const digits = byDigits(q.q);
      // Any part of the name ("Another" finds "T3 Another"), accents and case left out; "%" and "_" typed are letters.
      const byName = foldedLike(customers.name, folded);
      conds.push((digits ? or(byName, digits) : byName)!);
    }
    if (q.group_id) {
      const ids = (await db().select({ id: customerGroupMembers.customerId }).from(customerGroupMembers).where(eq(customerGroupMembers.groupId, q.group_id))).map((x) => x.id);
      if (ids.length === 0) return c.json({ data: [], next_cursor: null }, 200);
      conds.push(inArray(customers.id, ids));
    }
    const rows = await db()
      .select()
      .from(customers)
      .where(and(...conds))
      // A name that starts with the query comes first, so a short query keeps the obvious match on the first page.
      .orderBy(...(folded ? [desc(foldedLike(customers.name, folded, "start"))] : []), asc(customers.name), asc(customers.id))
      .limit(q.limit);
    return c.json({ data: await toCustomer(rows), next_cursor: null }, 200);
  });

  defineOp(app, { op: "customers.get", method: "get", path: "/v1/customers/{id}", tags: ["customers"], request: { params: z.object({ id: z.uuid() }) }, responses: { 200: jsonResponse(dataResponse(CustomerSchema)), ...errorResponses } }, async (c) => {
    const { id } = c.req.valid("param");
    const [row] = await db().select().from(customers).where(eq(customers.id, id)).limit(1);
    if (!row) throw AppError.notFound("customer", id);
    return c.json({ data: (await toCustomer([row]))[0]! }, 200);
  });

  defineOp(app, { op: "customers.upsert", method: "put", path: "/v1/customers", tags: ["customers"], request: { body: jsonBody(CustomerUpsert) }, responses: { 200: jsonResponse(mutationResponse(CustomerSchema)), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const b = c.req.valid("json");
    // Group membership decides who gets a group's discounts: the same Manager step as customer_groups.set_members.
    const groupRole = PERMISSIONS["customer_groups.set_members"].minRole;
    const role = principalRole(p);
    if (b.group_ids && !(role && roleAtLeast(role, groupRole))) throw AppError.permission(groupRole, false, "customer_groups.set_members");
    // ... and the same risk tier: a person whose ceiling stops set_members cannot reach it through upsert.
    if (b.group_ids && aboveCeiling(p, operation("customer_groups.set_members"))) throw new AppError("permission_denied", "Changing a customer's groups is above your risk ceiling", { remedy: "Use customer_groups.set_members, which becomes a proposal for a Manager to approve." });
    const mobile = b.mobile ? toE164(b.mobile, await merchantLocale(p.merchantId)) : (b.mobile ?? null);
    let row: typeof customers.$inferSelect | undefined;
    if (b.id) {
      [row] = await db()
        .update(customers)
        .set({ ...compact({ name: b.name, mobile, email: b.email, marketingConsent: b.marketing_consent, notes: b.notes, legacyId: b.legacy_id, archivedAt: b.archived === undefined ? undefined : b.archived ? new Date() : null }), updatedAt: new Date() })
        .where(and(eq(customers.id, b.id), eq(customers.merchantId, p.merchantId)))
        .returning();
      if (!row) {
        [row] = await db().insert(customers).values({ id: b.id, merchantId: p.merchantId, name: b.name, mobile, email: b.email ?? null, marketingConsent: b.marketing_consent ?? false, notes: b.notes ?? null, legacyId: b.legacy_id ?? null }).returning();
      }
    } else if (mobile) {
      // A row saved before mobiles were normalised ("5555550123") is the same customer: it takes the normalised number.
      await adoptLegacyMobile(p.merchantId, mobile, await merchantLocale(p.merchantId));
      [row] = await db()
        .insert(customers)
        .values({ merchantId: p.merchantId, name: b.name, mobile, email: b.email ?? null, marketingConsent: b.marketing_consent ?? false, notes: b.notes ?? null, legacyId: b.legacy_id ?? null })
        .onConflictDoUpdate({ target: [customers.merchantId, customers.mobile], set: { name: b.name, ...compact({ email: b.email, marketingConsent: b.marketing_consent, notes: b.notes, legacyId: b.legacy_id }), updatedAt: new Date() } })
        .returning();
    } else {
      [row] = await db().insert(customers).values({ merchantId: p.merchantId, name: b.name, mobile: null, email: b.email ?? null, marketingConsent: b.marketing_consent ?? false, notes: b.notes ?? null, legacyId: b.legacy_id ?? null }).returning();
    }
    if (b.group_ids) {
      await db().delete(customerGroupMembers).where(eq(customerGroupMembers.customerId, row!.id));
      if (b.group_ids.length) await db().insert(customerGroupMembers).values(b.group_ids.map((groupId) => ({ merchantId: p.merchantId, groupId, customerId: row!.id })));
    }
    const data = (await toCustomer([row!]))[0]!;
    const ev = await appendEvent({ merchantId: p.merchantId, outletId: null, type: "customer.upserted", aggregate: { kind: "customer", id: row!.id }, operationId: "customers.upsert", payload: { customer_name: data.name, consent: data.marketing_consent, group_ids: data.group_ids }, correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey") }, p);
    await recordAudit(p, { action: "customers.upsert", targetKind: "customer", targetId: row!.id, details: { consent: data.marketing_consent } });
    return c.json({ data: (await toCustomer([row!]))[0]!, events: [ev], warnings: [] }, 200);
  });

  const GroupSchema = z.object({ id: z.string(), name: z.string(), description: z.string().nullable(), archived: z.boolean() });
  defineCrud(app, {
    group: "customer_groups",
    path: "/v1/customer-groups",
    tag: "customers",
    noun: "customer group",
    table: customerGroups,
    columns: { id: customerGroups.id, merchantId: customerGroups.merchantId, archivedAt: customerGroups.archivedAt, name: customerGroups.name },
    api: GroupSchema,
    create: z.object({ id: z.uuid().optional(), name: z.string().trim().min(1), description: z.string().nullable().optional() }),
    patch: z.object({ name: z.string().trim().min(1).optional(), description: z.string().nullable().optional() }),
    roles: { write: "manager" },
    aggregateKind: "customer_group",
    toApi: (r) => ({ id: r.id, name: r.name, description: r.description, archived: r.archivedAt != null }),
    fromCreate: (b) => ({ id: b.id, merchantId: "", name: b.name, description: b.description ?? null }),
    fromPatch: (b) => compact({ name: b.name, description: b.description }),
  });

  defineOp(
    app,
    { op: "customer_groups.set_members", method: "post", path: "/v1/customer-groups/{id}/members", tags: ["customers"], request: { params: z.object({ id: z.uuid() }), body: jsonBody(z.object({ add: z.array(z.uuid()).optional(), remove: z.array(z.uuid()).optional() })) }, responses: { 200: jsonResponse(mutationResponse(z.object({ group_id: z.string(), member_count: z.number().int() }))), ...errorResponses } },
    async (c) => {
      const p = c.get("principal");
      const { id } = c.req.valid("param");
      const b = c.req.valid("json");
      const [g] = await db().select({ id: customerGroups.id }).from(customerGroups).where(eq(customerGroups.id, id)).limit(1);
      if (!g) throw AppError.notFound("customer group", id);
      if (b.remove?.length) await db().delete(customerGroupMembers).where(and(eq(customerGroupMembers.groupId, id), inArray(customerGroupMembers.customerId, b.remove)));
      if (b.add?.length) await db().insert(customerGroupMembers).values(b.add.map((customerId) => ({ merchantId: p.merchantId, groupId: id, customerId }))).onConflictDoNothing();
      const members = await db().select({ id: customerGroupMembers.customerId }).from(customerGroupMembers).where(eq(customerGroupMembers.groupId, id));
      const ev = await appendEvent({ merchantId: p.merchantId, outletId: null, type: "customer_group.members_changed", aggregate: { kind: "customer_group", id }, operationId: "customer_groups.set_members", payload: { add: b.add ?? [], remove: b.remove ?? [] }, correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey") }, p);
      await recordAudit(p, { action: "customer_groups.set_members", targetKind: "customer_group", targetId: id, details: { added: b.add?.length ?? 0, removed: b.remove?.length ?? 0 } });
      return c.json({ data: { group_id: id, member_count: members.length }, events: [ev], warnings: [] }, 200);
    },
  );
}
