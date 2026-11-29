import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "../src/modules.js";
import { buildApp } from "../src/app.js";
import { api, backOfficeSession, freshDb, seedMerchant, type SeededMerchant, type TestDb } from "./helpers.js";

// The back-office scope a person chose is kept on the register, so a fresh sign-in (another browser, cleared cookies)
// opens on it rather than on the first outlet by name.
let db: TestDb;
let A: SeededMerchant;
let B: SeededMerchant;
let call: ReturnType<typeof api>["call"];
type Scope = { brand_id: string | null; outlet_id: string | null };
const remember = (token: string, body: Scope) => call<{ data: Scope; code?: string; message?: string }>("PUT", "/v1/me/scope", { token, body });
const lastScope = async (token: string) => (await call<{ data: { last_scope: Scope | null } }>("GET", "/v1/me", { token })).body.data.last_scope;

beforeAll(async () => {
  db = await freshDb();
  call = api(buildApp()).call;
  A = await seedMerchant(db.sql, "Alpha");
  B = await seedMerchant(db.sql, "Beta");
});
afterAll(async () => db?.drop());

describe("auth.remember_scope", () => {
  it("stores the brand and outlet for this person only, and /v1/me returns it on the next session", async () => {
    expect(await lastScope(A.manager.token)).toBeNull();
    const saved = await remember(A.manager.token, { brand_id: A.brandId, outlet_id: A.outlet2Id });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    // A new session for the same person: a sign-in in another browser.
    const fresh = await backOfficeSession(db.sql, A.merchantId, A.manager.id);
    expect(await lastScope(fresh)).toEqual({ brand_id: A.brandId, outlet_id: A.outlet2Id });
    expect(await lastScope(A.admin.token)).toBeNull();
    // All of the brand's outlets is a scope too.
    expect((await remember(A.manager.token, { brand_id: A.brandId, outlet_id: null })).status).toBe(200);
    expect(await lastScope(fresh)).toEqual({ brand_id: A.brandId, outlet_id: null });
  });

  it("refuses an outlet or brand out of the person's reach, another brand's outlet, an archived one and another merchant's", async () => {
    // Olive works at outlet 2 only.
    expect((await remember(A.outlet2Cashier.token, { brand_id: A.brandId, outlet_id: A.outletId })).status).toBe(404);
    expect((await remember(A.outlet2Cashier.token, { brand_id: A.brandId, outlet_id: A.outlet2Id })).status).toBe(200);
    expect((await remember(A.admin.token, { brand_id: B.brandId, outlet_id: B.outletId })).status).toBe(404);
    expect((await remember(A.admin.token, { brand_id: null, outlet_id: A.outletId })).status).toBe(400);
    const other = randomUUID();
    await db.sql`insert into brands (id, merchant_id, name) values (${other}, ${A.merchantId}, 'Alpha Two')`;
    const wrongBrand = await remember(A.admin.token, { brand_id: other, outlet_id: A.outletId });
    expect(wrongBrand.status).toBe(400);
    expect(wrongBrand.body.message).toBe("That outlet belongs to another brand");
    await db.sql`update outlets set archived_at = now() where id = ${A.outlet2Id}`;
    const archived = await remember(A.admin.token, { brand_id: A.brandId, outlet_id: A.outlet2Id });
    expect(archived.status).toBe(400);
    expect(archived.body.message).toBe("That outlet is archived");
    await db.sql`update outlets set archived_at = null where id = ${A.outlet2Id}`;
    // Someone limited to the first brand cannot remember the second.
    await db.sql`update staff set brand_ids = ${[A.brandId]} where id = ${A.cashier.id}`;
    const token = A.cashier.token;
    expect((await remember(token, { brand_id: other, outlet_id: null })).status).toBe(404);
    expect((await remember(token, { brand_id: A.brandId, outlet_id: null })).status).toBe(200);
  });
});
