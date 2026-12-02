import type { OpenAPIHono } from "@hono/zod-openapi";
import { and, asc, desc, eq, getTableColumns, gte, inArray, isNull, lte, ne, or, sql } from "drizzle-orm";
import { RoleSchema, type AuditAction } from "@sail/shared";
import { db } from "../db/client.js";
import { withEveryOutlet } from "../db/every-outlet.js";
import { auditLog, outlets, staff } from "../db/schema/index.js";
import { AppError } from "../lib/errors.js";
import type { AppEnv } from "../lib/context.js";
import { defineOp, errorResponses, jsonBody, jsonResponse, listResponse, mutationResponse, z, untrusted, secret } from "../lib/openapi.js";
import { appendEvent } from "../lib/events.js";
import { recordAudit } from "../lib/audit.js";
import { auditLabels } from "../services/audit-labels.js";
import { hashSecret, pinLookup } from "../auth/tokens.js";
import { PIN_TAKEN_LIMITS, pinScope, returnPinAttempt, takePinAttempt } from "../services/pin-attempts.js";
import { endBackofficeAccess } from "../services/staff-access.js";

/**
 * An audit page cursor: microseconds since the epoch, an underscore, the entry id. Sixteen digits reach the year 2286,
 * past any entry the register writes, and stay inside bigint and the timestamp range, so a longer number is a 400.
 */
const AUDIT_CURSOR = /^\d{1,16}_[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

export const StaffSchema = z.object({
  id: z.string(),
  name: z.string(),
  initials: z.string().nullable(),
  email: z.string().nullable(),
  role: RoleSchema,
  outlet_ids: z.array(z.string()),
  brand_ids: z.array(z.string()),
  has_pin: z.boolean(),
  has_login: z.boolean(),
  active: z.boolean(),
  legacy_id: z.string().nullable(),
  risk_ceiling: z.string().nullable(),
});
const StaffInput = z.object({
  id: z.uuid().optional(),
  name: z.string().trim().min(1),
  initials: z.string().max(3).nullable().optional(),
  /** Stored lower-cased: one address is one person, whatever its case. */
  email: z.string().trim().toLowerCase().email().nullable().optional(),
  role: RoleSchema,
  outlet_ids: z.array(z.uuid()).optional(),
  brand_ids: z.array(z.uuid()).optional(),
  /** 6-digit POS PIN. Stored hashed. */
  pin: secret(z.string().regex(/^\d{6}$/)).nullable().optional(),
  legacy_id: z.string().nullable().optional(),
  risk_ceiling: z.enum(["T0", "T1", "T2", "T3"]).nullable().optional(),
});
const StaffPatch = StaffInput.omit({ id: true }).partial().extend({ active: z.boolean().optional() });

/**
 * Events and the audit log are kept for good and readable more widely than the team list (agents read the audit log),
 * so they record that a person's email changed, never the address.
 */
export function withoutContact<T extends { email?: unknown }>(v: T): Omit<T, "email"> & { email_changed?: true } {
  const { email, ...rest } = v;
  return email === undefined ? rest : { ...rest, email_changed: true };
}

export const toStaff = (s: typeof staff.$inferSelect) => ({
  id: s.id,
  name: s.name,
  initials: s.initials,
  email: s.email,
  role: s.role,
  outlet_ids: s.outletIds,
  brand_ids: s.brandIds,
  has_pin: s.pinHash != null,
  has_login: s.authSubject != null,
  active: s.active,
  legacy_id: s.legacyId,
  risk_ceiling: s.riskCeiling,
});

export const AuditEntrySchema = z.object({
  id: z.string(),
  occurred_at: z.string(),
  outlet_id: z.string().nullable(),
  actor_type: z.string(),
  actor_id: z.string(),
  actor_name: z.string().nullable(),
  actor_role: z.string().nullable(),
  on_behalf_of: z.string().nullable(),
  action: z.string(),
  target_kind: z.string(),
  target_id: z.string().nullable(),
  approver_id: z.string().nullable(),
  approver_name: z.string().nullable(),
  override_id: z.string().nullable(),
  reason: untrusted(z.string().nullable()),
  details: z.record(z.string(), z.unknown()),
  /** The target in an owner's words ("P-0007 · Bill 1", a product's name), or null when it no longer resolves. */
  target_label: z.string().nullable(),
  /** How `details.entered_value` reads: basis points of a percentage, or minor units of an amount. */
  value_kind: z.enum(["percent", "amount"]).nullable(),
});

function initialsFor(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");
}

export function staffRoutes(app: OpenAPIHono<AppEnv>) {
  defineOp(app, { op: "staff.list", method: "get", path: "/v1/staff", tags: ["team"], request: { query: z.object({ include_inactive: z.enum(["true", "false"]).optional() }) }, responses: { 200: jsonResponse(listResponse(StaffSchema)), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const q = c.req.valid("query");
    const where = q.include_inactive === "true" ? eq(staff.merchantId, p.merchantId) : and(eq(staff.merchantId, p.merchantId), eq(staff.active, true));
    const rows = await db().select().from(staff).where(where).orderBy(asc(staff.name));
    return c.json({ data: rows.map(toStaff), next_cursor: null }, 200);
  });

  /** An address already on another staff record, in any case (rows from before addresses were lower-cased included). */
  const assertEmailFree = async (merchantId: string, email: string | null | undefined, exceptId?: string) => {
    if (!email) return;
    const [taken] = await db().select({ id: staff.id }).from(staff).where(and(eq(staff.merchantId, merchantId), sql`lower(${staff.email}) = ${email}`, exceptId ? ne(staff.id, exceptId) : undefined)).limit(1);
    if (taken) throw new AppError("state_conflict", "Someone at this business already uses that email address", { remedy: "Use a different address, or edit the person who has it.", details: { field: "email" } });
  };

  /** A PIN is how the register knows who is signing in, so it must be unique; finding taken ones is limited (PIN_TAKEN_LIMITS). Free PINs give their attempt back. */
  const assertPinFree = async (p: { merchantId: string; id: string; stationId?: string }, pin: string | null | undefined, exceptId?: string) => {
    if (!pin) return;
    const scope = `pin_taken:${pinScope(p)}`;
    await takePinAttempt(p.merchantId, scope, PIN_TAKEN_LIMITS);
    const [taken] = await db().select({ id: staff.id }).from(staff).where(and(eq(staff.merchantId, p.merchantId), eq(staff.pinLookup, pinLookup(p.merchantId, pin)), exceptId ? ne(staff.id, exceptId) : undefined)).limit(1);
    if (taken) throw new AppError("state_conflict", "Someone at this business already uses that PIN", { remedy: "Choose a different six-digit PIN.", details: { field: "pin" } });
    await returnPinAttempt(p.merchantId, scope);
  };

  defineOp(app, { op: "staff.create", method: "post", path: "/v1/staff", tags: ["team"], request: { body: jsonBody(StaffInput) }, responses: { 201: jsonResponse(mutationResponse(StaffSchema)), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const body = c.req.valid("json");
    await assertEmailFree(p.merchantId, body.email);
    await assertPinFree(p, body.pin);
    const [row] = await db()
      .insert(staff)
      .values({
        id: body.id,
        merchantId: p.merchantId,
        name: body.name,
        initials: body.initials ?? initialsFor(body.name),
        email: body.email ?? null,
        role: body.role,
        outletIds: body.outlet_ids ?? [],
        brandIds: body.brand_ids ?? [],
        pinHash: body.pin ? hashSecret(body.pin) : null,
        pinLookup: body.pin ? pinLookup(p.merchantId, body.pin) : null,
        legacyId: body.legacy_id ?? null,
        riskCeiling: body.risk_ceiling ?? null,
      })
      .returning();
    const ev = await appendEvent({ merchantId: p.merchantId, outletId: null, type: "staff.created", aggregate: { kind: "staff", id: row!.id }, operationId: "staff.create", payload: withoutContact(toStaff(row!)), correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey") }, p);
    await recordAudit(p, { action: "staff.create", targetKind: "staff", targetId: row!.id, details: { name: row!.name, role: row!.role, outlet_ids: row!.outletIds } });
    return c.json({ data: toStaff(row!), events: [ev], warnings: [] }, 201);
  });

  defineOp(app, { op: "staff.update", method: "patch", path: "/v1/staff/{id}", tags: ["team"], request: { params: z.object({ id: z.uuid() }), body: jsonBody(StaffPatch) }, responses: { 200: jsonResponse(mutationResponse(StaffSchema)), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    if (id === p.id && body.role && body.role !== "admin") throw AppError.invariant("admin_self_demotion", "You cannot lower your own role", "Ask another Admin to change your role.");
    await assertEmailFree(p.merchantId, body.email, id);
    await assertPinFree(p, body.pin, id);
    const [before] = await db().select().from(staff).where(and(eq(staff.id, id), eq(staff.merchantId, p.merchantId))).limit(1);
    const [row] = await db()
      .update(staff)
      .set({
        ...(body.name !== undefined && { name: body.name }),
        ...(body.initials !== undefined && { initials: body.initials }),
        ...(body.email !== undefined && { email: body.email }),
        ...(body.role !== undefined && { role: body.role }),
        ...(body.outlet_ids !== undefined && { outletIds: body.outlet_ids }),
        ...(body.brand_ids !== undefined && { brandIds: body.brand_ids }),
        ...(body.pin !== undefined && { pinHash: body.pin ? hashSecret(body.pin) : null, pinLookup: body.pin ? pinLookup(p.merchantId, body.pin) : null, pinFailedAttempts: 0, pinLockedUntil: null }),
        ...(body.legacy_id !== undefined && { legacyId: body.legacy_id }),
        ...(body.risk_ceiling !== undefined && { riskCeiling: body.risk_ceiling }),
        ...(body.active !== undefined && { active: body.active }),
        updatedAt: new Date(),
      })
      .where(and(eq(staff.id, id), eq(staff.merchantId, p.merchantId)))
      .returning();
    if (!row) throw AppError.notFound("staff member", id);
    if (body.active === false) await endBackofficeAccess(id);
    // Only what changed: a form that sends every field back reports the field the owner changed, not all of them (review 3).
    const was: Record<string, unknown> = before ? { name: before.name, initials: before.initials, email: before.email, role: before.role, outlet_ids: before.outletIds, brand_ids: before.brandIds, legacy_id: before.legacyId, risk_ceiling: before.riskCeiling, active: before.active } : {};
    const changed = Object.fromEntries(Object.entries(body).filter(([k, v]) => !(k in was) || JSON.stringify(v ?? null) !== JSON.stringify(was[k] ?? null))) as typeof body;
    const { pin: _pin, ...auditable } = withoutContact(changed);
    const ev = await appendEvent({ merchantId: p.merchantId, outletId: null, type: "staff.updated", aggregate: { kind: "staff", id }, operationId: "staff.update", payload: { ...auditable, pin_changed: body.pin !== undefined }, correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey") }, p);
    await recordAudit(p, { action: "staff.update", targetKind: "staff", targetId: id, details: { ...auditable, pin_changed: body.pin !== undefined } });
    return c.json({ data: toStaff(row), events: [ev], warnings: [] }, 200);
  });

  defineOp(
    app,
    {
      op: "audit.list",
      method: "get",
      path: "/v1/audit",
      tags: ["team"],
      request: {
        query: z.object({
          actor_id: z.string().optional(),
          action: z.string().optional(),
          target_kind: z.string().optional(),
          target_id: z.string().optional(),
          /** Everything about one order: entries on the order and on its lines, bills and payments (they name it in their details). */
          order_id: z.uuid().optional(),
          /** Entries at this brand's outlets, and the merchant-wide ones (no outlet) except edits to another brand's outlet, product, menu, channel, station or layout: what the back office lists for the brand in scope. */
          brand_id: z.uuid().optional(),
          from: z.iso.datetime().optional(),
          to: z.iso.datetime().optional(),
          limit: z.coerce.number().int().min(1).max(500).default(100),
          /** The `next_cursor` of the page before: the last entry's time in microseconds and its id. */
          cursor: z.string().regex(AUDIT_CURSOR).optional(),
        }),
      },
      responses: { 200: jsonResponse(listResponse(AuditEntrySchema)), ...errorResponses },
    },
    async (c) => {
      const p = c.get("principal");
      const q = c.req.valid("query");
      const conds = [eq(auditLog.merchantId, p.merchantId)];
      let everyBrand = false;
      if (q.actor_id) conds.push(eq(auditLog.actorId, q.actor_id));
      if (q.brand_id) {
        // An entry with no outlet is the whole business's, unless what it changed belongs to one brand (an outlet, product,
        // menu, channel, station or layout of another brand): that one is left out, as are the entries at another brand's
        // outlets. Whose a target is gets decided with every brand in view (below): someone limited to one brand cannot
        // see another brand's rows, and must not get that brand's edits back because of it.
        const brand = q.brand_id;
        const brandOutlets = (await db().select({ id: outlets.id }).from(outlets).where(eq(outlets.brandId, brand))).map((o) => o.id);
        const ofAnotherBrand = sql`(
          (${auditLog.targetKind} = 'outlet' and exists (select 1 from outlets x where x.id::text = ${auditLog.targetId} and x.brand_id <> ${brand}))
          or (${auditLog.targetKind} = 'product' and exists (select 1 from products x where x.id::text = ${auditLog.targetId} and x.brand_id <> ${brand}))
          or (${auditLog.targetKind} = 'menu' and exists (select 1 from menus x where x.id::text = ${auditLog.targetId} and x.brand_id <> ${brand}))
          or (${auditLog.targetKind} = 'channel_link' and exists (select 1 from channel_links x where x.id::text = ${auditLog.targetId} and x.brand_id <> ${brand}))
          or (${auditLog.targetKind} = 'station' and exists (select 1 from stations x where x.id::text = ${auditLog.targetId} and x.brand_id <> ${brand}))
          or (${auditLog.targetKind} = 'layout' and exists (select 1 from pos_layouts x where x.id::text = ${auditLog.targetId} and x.brand_id <> ${brand})))`;
        conds.push(brandOutlets.length > 0 ? or(and(isNull(auditLog.outletId), sql`not ${ofAnotherBrand}`), inArray(auditLog.outletId, brandOutlets))! : and(isNull(auditLog.outletId), sql`not ${ofAnotherBrand}`)!);
        everyBrand = true;
      }
      // The filter is free text from the address and is compared as text, so an action outside the list finds its older rows.
      if (q.action) conds.push(eq(auditLog.action, q.action as AuditAction));
      if (q.target_kind) conds.push(eq(auditLog.targetKind, q.target_kind));
      if (q.target_id) conds.push(eq(auditLog.targetId, q.target_id));
      if (q.order_id) conds.push(sql`(${auditLog.targetId} = ${q.order_id} or ${auditLog.details}->>'order_id' = ${q.order_id})`);
      if (q.from) conds.push(gte(auditLog.occurredAt, new Date(q.from)));
      if (q.to) conds.push(lte(auditLog.occurredAt, new Date(q.to)));
      // Keyset on (time, id) at the column's full precision: entries one transaction writes share a time, and a cursor
      // cut to milliseconds would skip the entries within that millisecond. Only strings reach the raw fragment.
      if (q.cursor) {
        const [micros, id] = q.cursor.split("_") as [string, string];
        conds.push(sql`(${auditLog.occurredAt}, ${auditLog.id}) < (timestamptz 'epoch' + ${micros}::bigint * interval '1 microsecond', ${id}::uuid)`);
      }
      const read = () =>
        db()
          .select({ ...getTableColumns(auditLog), cursorAt: sql<string>`(extract(epoch from ${auditLog.occurredAt}) * 1000000)::bigint::text` })
          .from(auditLog)
          .where(and(...conds))
          .orderBy(desc(auditLog.occurredAt), desc(auditLog.id))
          .limit(q.limit + 1);
      // The audit log itself is the merchant's (tenant policy only): seeing every brand changes which targets are known
      // to be another brand's, not which entries can be read.
      const rows = everyBrand ? await withEveryOutlet(read) : await read();
      const page = rows.slice(0, q.limit);
      const last = page[page.length - 1];
      const next = rows.length > q.limit && last ? `${last.cursorAt}_${last.id}` : null;
      const labels = await auditLabels(p.merchantId, page);
      return c.json(
        {
          data: page.map((a) => ({
            id: a.id,
            occurred_at: a.occurredAt.toISOString(),
            outlet_id: a.outletId,
            actor_type: a.actorType,
            actor_id: a.actorId,
            actor_name: a.actorName,
            actor_role: a.actorRole,
            on_behalf_of: a.onBehalfOf,
            action: a.action,
            target_kind: a.targetKind,
            target_id: a.targetId,
            approver_id: a.approverId,
            approver_name: a.approverName,
            override_id: a.overrideId,
            reason: a.reason,
            details: a.details,
            target_label: labels.get(a.id)?.target_label ?? null,
            value_kind: labels.get(a.id)?.value_kind ?? null,
          })),
          next_cursor: next,
        },
        200,
      );
    },
  );
}
