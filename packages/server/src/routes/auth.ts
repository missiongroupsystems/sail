import type { OpenAPIHono } from "@hono/zod-openapi";
import { RoleSchema } from "@sail/shared";
import type { AppEnv } from "../lib/context.js";
import { dataResponse, defineOp, errorResponses, jsonBody, jsonResponse, mutationResponse, z } from "../lib/openapi.js";
import { brandScopeFor, outletScopeFor, outletVisible, principalRole } from "../auth/principal.js";
import { and, eq } from "drizzle-orm";
import { db } from "../db/client.js";
import { brands, outlets, staff } from "../db/schema/index.js";
import { AppError } from "../lib/errors.js";

const ScopeSchema = z.object({
  brand_id: z.uuid().nullable(),
  /** Null: all of the brand's outlets. */
  outlet_id: z.uuid().nullable(),
});

export const MeSchema = z.object({
  type: z.enum(["staff", "station", "guest", "relay", "agent"]),
  id: z.string(),
  merchant_id: z.string(),
  role: RoleSchema.nullable(),
  name: z.string().nullable(),
  /** The initials set on the staff record, so every chip shows the same ones as Team (null: worked out from the name). */
  initials: z.string().nullable(),
  outlet_scope: z.string(),
  outlet_id: z.string().nullable(),
  station_id: z.string().nullable(),
  via: z.string().nullable(),
  risk_ceiling: z.string().nullable(),
  agent: z.object({ identity_id: z.string(), session_id: z.string(), toolsets: z.array(z.string()), on_behalf_of: z.string().nullable() }).nullable(),
  /** The back-office scope a person last chose (auth.remember_scope), or null. It may since have been archived or taken out of their reach: the back office checks it against what they can see now. */
  last_scope: ScopeSchema.nullable(),
});

export function authRoutes(app: OpenAPIHono<AppEnv>) {
  defineOp(app, { op: "auth.me", method: "get", path: "/v1/me", tags: ["auth"], responses: { 200: jsonResponse(dataResponse(MeSchema)), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const [row] = p.type === "staff" ? await db().select({ initials: staff.initials, lastScope: staff.lastScope }).from(staff).where(eq(staff.id, p.id)).limit(1) : [];
    return c.json(
      {
        data: {
          type: p.type,
          id: p.id,
          merchant_id: p.merchantId,
          role: principalRole(p),
          name: "name" in p ? p.name : null,
          initials: row?.initials ?? null,
          outlet_scope: outletScopeFor(p),
          outlet_id: "outletId" in p ? (p.outletId ?? null) : null,
          station_id: "stationId" in p ? (p.stationId ?? null) : null,
          via: p.type === "staff" ? p.via : null,
          risk_ceiling: p.type === "staff" || p.type === "agent" ? p.riskCeiling : null,
          agent: p.type === "agent" ? { identity_id: p.identityId, session_id: p.sessionId, toolsets: p.toolsets, on_behalf_of: p.onBehalfOf } : null,
          last_scope: row?.lastScope ?? null,
        },
      },
      200,
    );
  });

  defineOp(app, { op: "auth.remember_scope", method: "put", path: "/v1/me/scope", tags: ["auth"], request: { body: jsonBody(ScopeSchema) }, responses: { 200: jsonResponse(mutationResponse(ScopeSchema)), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    if (p.type !== "staff") throw new AppError("permission_denied", "Only a person signed in to the back office has a scope to remember", { remedy: "Sign in to the back office." });
    const body = c.req.valid("json");
    if (body.outlet_id && !body.brand_id) throw AppError.validation("An outlet is remembered with its brand", { remedy: "Send the outlet's brand_id too." });
    if (body.brand_id) {
      const scope = brandScopeFor(p);
      const [brand] = await db().select({ id: brands.id, archivedAt: brands.archivedAt }).from(brands).where(and(eq(brands.id, body.brand_id), eq(brands.merchantId, p.merchantId))).limit(1);
      if (!brand || (scope !== "*" && !scope.split(",").includes(brand.id))) throw AppError.notFound("brand", body.brand_id);
      if (brand.archivedAt) throw AppError.validation("That brand is archived", { remedy: "Choose a live brand." });
    }
    if (body.outlet_id) {
      if (!(await outletVisible(p, body.outlet_id))) throw AppError.notFound("outlet", body.outlet_id);
      const [outlet] = await db().select({ brandId: outlets.brandId, archivedAt: outlets.archivedAt }).from(outlets).where(eq(outlets.id, body.outlet_id)).limit(1);
      if (!outlet) throw AppError.notFound("outlet", body.outlet_id);
      if (outlet.brandId !== body.brand_id) throw AppError.validation("That outlet belongs to another brand", { remedy: "Send the outlet with its own brand." });
      if (outlet.archivedAt) throw AppError.validation("That outlet is archived", { remedy: "Choose a live outlet." });
    }
    const scope = { brand_id: body.brand_id, outlet_id: body.outlet_id };
    await db().update(staff).set({ lastScope: scope }).where(and(eq(staff.id, p.id), eq(staff.merchantId, p.merchantId)));
    return c.json({ data: scope, events: [], warnings: [] }, 200);
  });
}
