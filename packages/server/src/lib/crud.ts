/* eslint-disable @typescript-eslint/no-explicit-any */
import type { OpenAPIHono } from "@hono/zod-openapi";
import { and, asc, eq, getTableName, isNull, sql, type SQL } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import { isDeepStrictEqual } from "node:util";
import { OPERATIONS, registerOperations, type OperationSpec, type PrincipalKind, type Role, type AuditAction } from "@sail/shared";
import { db } from "../db/client.js";
import { AppError } from "./errors.js";
import type { AppEnv } from "./context.js";
import { defineOp, errorResponses, jsonBody, jsonResponse, listResponse, mutationResponse, dataResponse, z } from "./openapi.js";
import { appendEvent } from "./events.js";
import { recordAudit } from "./audit.js";
import { outletVisible, type Principal } from "../auth/principal.js";

/**
 * A factory for simple reference entities (categories, tender types, void
 * reasons, areas, tables, customer groups...): list, get, create, update, with
 * events, audit, tenancy and optional outlet scoping. Anything with nested
 * structure gets hand-written routes instead.
 */
/** A group whose `.create` and `.update` are both audit actions. */
type CrudGroup = { [A in AuditAction]: A extends `${infer G}.create` ? (`${G}.update` extends AuditAction ? G : never) : never }[AuditAction];

export type CrudConfig<TTable extends PgTable, TApi extends z.ZodTypeAny, TCreate extends z.ZodTypeAny, TPatch extends z.ZodTypeAny> = {
  /** Operation group, for example `tender_types` → ops `tender_types.list|get|create|update`. Its create and update are audited, so both must be AUDIT_ACTIONS. */
  group: CrudGroup;
  path: string;
  tag: string;
  noun: string;
  table: TTable;
  columns: { id: PgColumn; merchantId: PgColumn; archivedAt?: PgColumn; outletId?: PgColumn; sort?: PgColumn; name?: PgColumn };
  api: TApi;
  create: TCreate;
  patch: TPatch;
  toApi: (row: TTable["$inferSelect"]) => z.infer<TApi>;
  fromCreate: (body: z.infer<TCreate>, principal: Principal) => TTable["$inferInsert"];
  fromPatch: (body: z.infer<TPatch>) => Partial<TTable["$inferInsert"]>;
  /** Checks a change against the stored row before it is written (the row as it would be after the patch, and the patch); may refuse. */
  checkUpdate?: (merged: TTable["$inferSelect"], changed: Record<string, unknown>) => void | Promise<void>;
  /** Runs before a new row is written, once its outlet is known to be the caller's: may refuse, or fill in values. */
  prepareCreate?: (values: Record<string, unknown>, p: Principal) => Promise<void>;
  /** Roles: reads default to server, writes default to admin (config.edit). */
  roles?: { read?: Role | null; write?: Role };
  principals?: { read?: PrincipalKind[]; write?: PrincipalKind[] };
  aggregateKind: string;
  /**
   * `sort` on a save is the row's place among the merchant's live rows (0 first), not a free number: the live rows are
   * renumbered 0..n-1 in the same transaction, so the stored numbers are dense and unique from then on. A place beyond
   * the last is the last; an unchanged place leaves every stored number as it was. Restoring a row places it (at the
   * `sort` sent, else last); archiving keeps its number and moves no other row. Needs `sort` and `archivedAt`.
   */
  places?: boolean;
  /** What the create's audit entry records (default: the row's name). */
  createAudit?: (row: z.infer<TApi>) => Record<string, unknown>;
  /** Extra list filters from the query string. */
  listQuery?: z.ZodObject<z.ZodRawShape>;
  listWhere?: (q: Record<string, unknown>) => SQL[];
  mcp?: { read: boolean };
};

export function defineCrud<TTable extends PgTable, TApi extends z.ZodTypeAny, TCreate extends z.ZodTypeAny, TPatch extends z.ZodTypeAny>(app: OpenAPIHono<AppEnv>, cfg: CrudConfig<TTable, TApi, TCreate, TPatch>) {
  const readRole = cfg.roles?.read === undefined ? "server" : cfg.roles.read;
  const writeRole = cfg.roles?.write ?? "admin";
  const readPrincipals = cfg.principals?.read ?? ["staff", "station", "agent"];
  const writePrincipals = cfg.principals?.write ?? ["staff", "agent"];
  const base = (op: string, summary: string, tier: OperationSpec["tier"], minRole: Role | null, principals: PrincipalKind[], emits: string[], expose: boolean): OperationSpec => ({
    op,
    summary,
    description: summary,
    tier,
    minRole,
    overrideAllowed: false,
    reasonRequired: false,
    dryRun: false,
    principals,
    emits,
    mcp: { expose, toolsets: expose ? ["pos.read", "config.author"] : [] },
  });
  const g = cfg.group;
  const specs: Record<string, OperationSpec> = {
    [`${g}.list`]: base(`${g}.list`, `List ${cfg.noun}s`, "T0", readRole, readPrincipals, [], cfg.mcp?.read ?? true),
    [`${g}.get`]: base(`${g}.get`, `Get a ${cfg.noun}`, "T0", readRole, readPrincipals, [], cfg.mcp?.read ?? true),
    [`${g}.create`]: base(`${g}.create`, `Create a ${cfg.noun}`, "T3", writeRole, writePrincipals, [`${cfg.aggregateKind}.created`], false),
    [`${g}.update`]: base(`${g}.update`, `Update a ${cfg.noun}`, "T3", writeRole, writePrincipals, [`${cfg.aggregateKind}.updated`], false),
  };
  // Each app build defines the routes again; the operations are registered by the first, and a later build must find
  // exactly these specs (anything else registered under the same keys is refused by registerOperations).
  const fresh = Object.fromEntries(Object.entries(specs).filter(([k, v]) => !(Object.hasOwn(OPERATIONS, k) && isDeepStrictEqual(OPERATIONS[k], v))));
  registerOperations(fresh);

  const baseQuery = z.object({ include_archived: z.enum(["true", "false"]).optional(), outlet_id: z.uuid().optional() });
  const listQuery = cfg.listQuery ? baseQuery.extend(cfg.listQuery.shape) : baseQuery;
  const patchWithArchive = cfg.columns.archivedAt ? (cfg.patch as unknown as z.ZodObject<z.ZodRawShape>).extend({ archived: z.boolean().optional() }) : cfg.patch;

  /**
   * Lock order for a `places` resource: this lock, then rows. Every create and update of the table takes it first, before
   * any row lock, so two saves of one merchant run one after the other instead of each holding a row the other waits on
   * (a deadlock). Held until commit; every read after it sees the rows as the save before it left them.
   */
  const lockPlaces = async (merchantId: string) => {
    if (cfg.places) await db().execute(sql`select pg_advisory_xact_lock(hashtextextended(${`crud.places:${getTableName(cfg.table)}:${merchantId}`}, 0))`);
  };

  /**
   * Puts row `id` (a new row when null) at `want` among the merchant's live rows and renumbers the others 0..n-1 around
   * it, returning the row's own number. An unchanged place returns the stored number and writes nothing.
   */
  const place = async (merchantId: string, id: string | null, want: number): Promise<number> => {
    const { id: idCol, merchantId: mCol, archivedAt, sort, name } = cfg.columns;
    const rows = (await db()
      .select({ id: idCol, sort: sort! })
      .from(cfg.table as PgTable)
      .where(and(eq(mCol, merchantId), isNull(archivedAt!)))
      .orderBy(asc(sort!), ...(name ? [asc(name)] : []), asc(idCol))
      .for("update")) as { id: string; sort: number }[];
    const others = rows.filter((r) => r.id !== id);
    const at = Math.min(Math.max(0, want), others.length);
    const self = rows.findIndex((r) => r.id === id);
    if (self === at) return rows[self]!.sort;
    for (const [i, r] of others.entries()) {
      const n = i < at ? i : i + 1;
      if (r.sort !== n) await db().update(cfg.table as PgTable).set({ sort: n } as never).where(eq(idCol, r.id));
    }
    return at;
  };

  defineOp(app, ({ op: `${g}.list`, method: "get", path: cfg.path, tags: [cfg.tag], request: { query: listQuery }, responses: { 200: jsonResponse(listResponse(cfg.api)), ...errorResponses } }) as never, (async (c: any) => {
    const p = c.get("principal");
    const q = c.req.valid("query") as Record<string, unknown> & { include_archived?: string; outlet_id?: string };
    // An outlet the person cannot see (another merchant's, or one outside their scope) is refused, not ignored: a list
    // without outlets would otherwise answer with the merchant's own rows as if the filter applied (F notes).
    if (q.outlet_id && !(await outletVisible(p, q.outlet_id))) throw AppError.notFound("outlet", q.outlet_id);
    const conds: SQL[] = [eq(cfg.columns.merchantId, p.merchantId)];
    if (cfg.columns.archivedAt && q.include_archived !== "true") conds.push(isNull(cfg.columns.archivedAt));
    if (cfg.columns.outletId && q.outlet_id) conds.push(eq(cfg.columns.outletId, q.outlet_id));
    if (cfg.listWhere) conds.push(...cfg.listWhere(q));
    const order = cfg.columns.sort ? [asc(cfg.columns.sort), ...(cfg.columns.name ? [asc(cfg.columns.name)] : []), asc(cfg.columns.id)] : cfg.columns.name ? [asc(cfg.columns.name)] : [];
    const rows = await db()
      .select()
      .from(cfg.table as PgTable)
      .where(and(...conds))
      .orderBy(...order);
    return c.json({ data: rows.map((r) => cfg.toApi(r as TTable["$inferSelect"])), next_cursor: null }, 200);
  }) as never);

  defineOp(app, ({ op: `${g}.get`, method: "get", path: `${cfg.path}/{id}`, tags: [cfg.tag], request: { params: z.object({ id: z.uuid() }) }, responses: { 200: jsonResponse(dataResponse(cfg.api)), ...errorResponses } }) as never, (async (c: any) => {
    const p = c.get("principal");
    const { id } = c.req.valid("param");
    const [row] = await db()
      .select()
      .from(cfg.table as PgTable)
      .where(and(eq(cfg.columns.id, id), eq(cfg.columns.merchantId, p.merchantId)))
      .limit(1);
    if (!row) throw AppError.notFound(cfg.noun, id);
    return c.json({ data: cfg.toApi(row as TTable["$inferSelect"]) }, 200);
  }) as never);

  defineOp(app, ({ op: `${g}.create`, method: "post", path: cfg.path, tags: [cfg.tag], request: { body: jsonBody(cfg.create) }, responses: { 201: jsonResponse(mutationResponse(cfg.api)), ...errorResponses } }) as never, (async (c: any) => {
    const p = c.get("principal");
    const body = c.req.valid("json") as z.infer<TCreate>;
    await lockPlaces(p.merchantId);
    const values = cfg.fromCreate(body, p) as Record<string, unknown>;
    const outletId = (values["outletId"] as string | undefined) ?? null;
    if (outletId && !(await outletVisible(p, outletId))) throw AppError.notFound("outlet", outletId);
    if (cfg.prepareCreate) await cfg.prepareCreate(values, p);
    if (cfg.places && typeof (body as { sort?: unknown }).sort === "number") values["sort"] = await place(p.merchantId, null, values["sort"] as number);
    const [row] = await db()
      .insert(cfg.table as PgTable)
      .values({ ...values, merchantId: p.merchantId } as never)
      .returning();
    const apiRow = cfg.toApi(row as TTable["$inferSelect"]);
    const id = (row as { id: string }).id;
    const ev = await appendEvent({ merchantId: p.merchantId, outletId, type: `${cfg.aggregateKind}.created`, aggregate: { kind: cfg.aggregateKind, id }, operationId: `${g}.create`, payload: apiRow, correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey") }, p);
    await recordAudit(p, { action: `${g}.create`, targetKind: cfg.aggregateKind, targetId: id, outletId, details: cfg.createAudit ? cfg.createAudit(apiRow) : { name: (apiRow as { name?: string }).name } });
    return c.json({ data: apiRow, events: [ev], warnings: [] }, 201);
  }) as never);

  defineOp(app, ({ op: `${g}.update`, method: "patch", path: `${cfg.path}/{id}`, tags: [cfg.tag], request: { params: z.object({ id: z.uuid() }), body: jsonBody(patchWithArchive as z.ZodTypeAny) }, responses: { 200: jsonResponse(mutationResponse(cfg.api)), ...errorResponses } }) as never, (async (c: any) => {
    const p = c.get("principal");
    const { id } = c.req.valid("param");
    const body = c.req.valid("json") as z.infer<TPatch> & { archived?: boolean };
    const set = cfg.fromPatch(body) as Record<string, unknown>;
    if (cfg.columns.archivedAt && body.archived !== undefined) set["archivedAt"] = body.archived ? new Date() : null;
    if (Object.keys(set).length === 0) throw AppError.validation("Nothing to update");
    await lockPlaces(p.merchantId);
    // Locked, so the audit compares against the row this update replaces, not one a concurrent save has since changed.
    const [stored] = await db().select().from(cfg.table as PgTable).where(and(eq(cfg.columns.id, id), eq(cfg.columns.merchantId, p.merchantId))).limit(1).for("update");
    if (stored && cfg.places) {
      // An archived row has no place: its stored number is kept until it is restored. A restored row is placed (last
      // when no place is sent).
      const was = (stored as Record<string, unknown>)["archivedAt"] == null;
      const live = set["archivedAt"] === undefined ? was : set["archivedAt"] === null;
      if (!live && set["sort"] !== undefined) set["sort"] = (stored as Record<string, unknown>)["sort"];
      else if (live && (typeof set["sort"] === "number" || !was)) set["sort"] = await place(p.merchantId, id, typeof set["sort"] === "number" ? set["sort"] : Number.MAX_SAFE_INTEGER);
    }
    if (stored && cfg.checkUpdate) await cfg.checkUpdate({ ...(stored as TTable["$inferSelect"]), ...set } as TTable["$inferSelect"], set);
    const [row] = await db()
      .update(cfg.table as PgTable)
      .set(set as never)
      .where(and(eq(cfg.columns.id, id), eq(cfg.columns.merchantId, p.merchantId)))
      .returning();
    if (!row) throw AppError.notFound(cfg.noun, id);
    const apiRow = cfg.toApi(row as TTable["$inferSelect"]);
    const outletId = ((row as Record<string, unknown>)["outletId"] as string | undefined) ?? null;
    // A place is recorded as stored (clamped, or kept on an archived row), not as sent.
    const record = cfg.places && (body as { sort?: unknown }).sort !== undefined ? { ...(body as Record<string, unknown>), sort: (apiRow as { sort?: unknown }).sort } : (body as Record<string, unknown>);
    const ev = await appendEvent({ merchantId: p.merchantId, outletId, type: `${cfg.aggregateKind}.updated`, aggregate: { kind: cfg.aggregateKind, id }, operationId: `${g}.update`, payload: record, correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey") }, p);
    // The audit names what the save changed: a sheet sends every field, and a save that changed nothing leaves no entry.
    const changed = stored ? changedFields(record, cfg.toApi(stored as TTable["$inferSelect"]) as Record<string, unknown>, apiRow as Record<string, unknown>) : record;
    if (Object.keys(changed).length > 0) await recordAudit(p, { action: `${g}.update`, targetKind: cfg.aggregateKind, targetId: id, outletId, details: changed });
    return c.json({ data: apiRow, events: [ev], warnings: [] }, 200);
  }) as never);
}

/**
 * The fields of a PATCH body whose value differs between the record before and after it. A field the API does not read
 * back (no key in `after`) counts as changed, since there is nothing to compare it with.
 */
export function changedFields(body: Record<string, unknown>, before: Record<string, unknown>, after: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(body)) {
    if (v === undefined) continue;
    if (!(k in after) || JSON.stringify(before[k]) !== JSON.stringify(after[k])) out[k] = v;
  }
  return out;
}

/** Drop undefined keys so a PATCH only touches the fields it names. */
export function compact<T extends Record<string, unknown>>(obj: T): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) if (v !== undefined) out[k] = v;
  return out as Partial<T>;
}
