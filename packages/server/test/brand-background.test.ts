import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "../src/modules.js";
import { buildApp } from "../src/app.js";
import { api, freshDb, seedMerchant, type SeededMerchant, type TestDb } from "./helpers.js";

/**
 * A brand's background colour for the guest app: a `#rrggbb` hex or null (the default white page). Anything else is
 * refused under the field and nothing is stored; a brand that never set one, or reset it, reads null, as does the
 * menu the guest app is given.
 */
let db: TestDb;
let A: SeededMerchant;
let B: SeededMerchant;
let call: ReturnType<typeof api>["call"];
const ids = { product: randomUUID(), menu: randomUUID(), link: randomUUID() };
type BrandBody = { data: { background_color: string | null; accent_color: string | null } };
type Refusal = { code: string; details?: { field?: string; fields?: { field: string }[] } };

beforeAll(async () => {
  db = await freshDb();
  call = api(buildApp()).call;
  A = await seedMerchant(db.sql, "Alpha");
  B = await seedMerchant(db.sql, "Beta");
  const t = A.admin.token;
  for (const [path, body] of [
    ["/v1/products", { id: ids.product, name: "Kopi", price: 180 }],
    ["/v1/menus", { id: ids.menu, brand_id: A.brandId, name: "M", sections: [{ name: "All", items: [{ product_id: ids.product }] }] }],
    ["/v1/channel-links", { id: ids.link, channel: "scan_to_order", outlet_id: A.outletId, brand_id: A.brandId, menu_id: ids.menu }],
  ] as const) {
    const r = await call("POST", path, { token: t, body });
    expect(r.status, `${path} ${JSON.stringify(r.body)}`).toBeLessThan(300);
  }
});
afterAll(async () => db.drop());

const stored = async (id: string) => (await db.sql<{ background_color: string | null }[]>`select background_color from brands where id = ${id}`)[0]!.background_color;
const menuBrand = async () => (await call<{ data: { brand: { background_color: string | null } } }>("GET", `/v1/channel-links/${ids.link}/menu`, { token: A.admin.token })).body.data.brand;

describe("a brand's background colour", () => {
  it("is null for a brand that never set one, in the brand and in the guest's menu", async () => {
    const list = await call<{ data: { id: string; background_color: string | null }[] }>("GET", "/v1/brands", { token: A.admin.token });
    expect(list.body.data.find((b) => b.id === A.brandId)).toMatchObject({ background_color: null });
    const created = await call<BrandBody>("POST", "/v1/brands", { token: A.admin.token, body: { name: "No background" } });
    expect(created.status).toBe(201);
    expect(created.body.data.background_color).toBeNull();
    expect((await menuBrand()).background_color).toBeNull();
  });

  it("refuses anything but a 6-digit hex, on create and on update, and stores nothing", async () => {
    for (const background_color of ["#fff", "white", "F6F1E7", "#F6F1E", "#F6F1E7FF", "#GGGGGG", "", "rgb(0,0,0)"]) {
      const created = await call<Refusal>("POST", "/v1/brands", { token: A.admin.token, body: { name: `Bad ${background_color}`, background_color } });
      expect(created.status, `${background_color}: ${JSON.stringify(created.body)}`).toBe(400);
      expect(JSON.stringify(created.body)).toContain("background_color");
      const patched = await call<Refusal>("PATCH", `/v1/brands/${A.brandId}`, { token: A.admin.token, body: { background_color } });
      expect(patched.status, background_color).toBe(400);
      expect(await stored(A.brandId)).toBeNull();
    }
    const [left] = await db.sql<{ n: number }[]>`select count(*)::int as n from brands where name like 'Bad %'`;
    expect(left!.n).toBe(0);
  });

  it("is set, given to the guest app with the menu, left alone by an edit that does not send it, and reset with null", async () => {
    const id = A.brandId;
    const set = await call<BrandBody>("PATCH", `/v1/brands/${id}`, { token: A.admin.token, body: { background_color: "#14213D" } });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    expect(set.body.data.background_color).toBe("#14213D");
    expect((await menuBrand()).background_color).toBe("#14213D");
    const renamed = await call<BrandBody>("PATCH", `/v1/brands/${id}`, { token: A.admin.token, body: { accent_color: "#B4235E" } });
    expect(renamed.body.data).toMatchObject({ background_color: "#14213D", accent_color: "#B4235E" });
    const reset = await call<BrandBody>("PATCH", `/v1/brands/${id}`, { token: A.admin.token, body: { background_color: null } });
    expect(reset.body.data.background_color).toBeNull();
    expect(await stored(id)).toBeNull();
    expect((await menuBrand()).background_color).toBeNull();
  });

  it("is taken on create", async () => {
    const r = await call<BrandBody>("POST", "/v1/brands", { token: A.admin.token, body: { name: "Cream", background_color: "#F6F1E7" } });
    expect(r.status).toBe(201);
    expect(r.body.data.background_color).toBe("#F6F1E7");
  });

  it("refuses a mid tone or a saturated colour the guest page cannot keep its text hierarchy on, under the field, and stores nothing", async () => {
    for (const background_color of ["#777777", "#2E8B57", "#B4235E"]) {
      const created = await call<Refusal & { message: string }>("POST", "/v1/brands", { token: A.admin.token, body: { name: `Mid ${background_color}`, background_color } });
      expect(created.status, `${background_color}: ${JSON.stringify(created.body)}`).toBe(400);
      expect(created.body).toMatchObject({ code: "validation", message: "Pick a lighter or darker colour so text stays readable.", details: { field: "background_color" } });
      const patched = await call<Refusal>("PATCH", `/v1/brands/${A.brandId}`, { token: A.admin.token, body: { background_color } });
      expect(patched.status, background_color).toBe(400);
      expect(patched.body).toMatchObject({ code: "validation", details: { field: "background_color" } });
      expect(await stored(A.brandId)).toBeNull();
    }
    const [left] = await db.sql<{ n: number }[]>`select count(*)::int as n from brands where name like 'Mid %'`;
    expect(left!.n).toBe(0);
  });

  it("is stored upper-cased, on create and on update", async () => {
    const created = await call<BrandBody & { data: { id: string } }>("POST", "/v1/brands", { token: A.admin.token, body: { name: "Lower", background_color: "#f6f1e7" } });
    expect(created.body.data.background_color).toBe("#F6F1E7");
    const patched = await call<BrandBody>("PATCH", `/v1/brands/${created.body.data.id}`, { token: A.admin.token, body: { background_color: "#14213d" } });
    expect(patched.body.data.background_color).toBe("#14213D");
    expect(await stored(created.body.data.id)).toBe("#14213D");
  });

  it("does not check a stored background sent back unchanged: a brand on a colour the rule now refuses can still be renamed", async () => {
    const created = await call<{ data: { id: string } }>("POST", "/v1/brands", { token: A.admin.token, body: { name: "Kept" } });
    const id = created.body.data.id;
    await db.sql`update brands set background_color = '#2E8B57' where id = ${id}`;
    // Sent back as stored, and in lower case as a colour picker gives it: the same colour either way.
    for (const background_color of ["#2E8B57", "#2e8b57"]) {
      const renamed = await call<BrandBody & { data: { name: string } }>("PATCH", `/v1/brands/${id}`, { token: A.admin.token, body: { name: `Kept ${background_color}`, background_color } });
      expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
      expect(renamed.body.data.name).toBe(`Kept ${background_color}`);
    }
    expect(await stored(id)).toBe("#2E8B57");
    // A change to another refused colour is still checked.
    const changed = await call<Refusal>("PATCH", `/v1/brands/${id}`, { token: A.admin.token, body: { background_color: "#777777" } });
    expect(changed.status).toBe(400);
    expect(changed.body).toMatchObject({ code: "validation", details: { field: "background_color" } });
    expect(await stored(id)).toBe("#2E8B57");
  });

  it("is refused to a role that cannot edit the set-up, and stays as it was", async () => {
    for (const who of [A.cashier, A.server]) {
      const r = await call<Refusal>("PATCH", `/v1/brands/${A.brandId}`, { token: who.token, body: { background_color: "#14213D" } });
      expect(r.status, JSON.stringify(r.body)).toBe(403);
      expect(r.body.code).toBe("permission_denied");
    }
    expect(await stored(A.brandId)).toBeNull();
  });

  it("cannot be set on another merchant's brand: it answers as a missing one and the brand keeps its colour", async () => {
    const r = await call<Refusal>("PATCH", `/v1/brands/${B.brandId}`, { token: A.admin.token, body: { background_color: "#14213D" } });
    expect(r.status, JSON.stringify(r.body)).toBe(404);
    expect(await stored(B.brandId)).toBeNull();
  });

  it("is written to the audit log and the brand.updated event when it changes", async () => {
    const r = await call<BrandBody>("PATCH", `/v1/brands/${A.brandId}`, { token: A.admin.token, body: { background_color: "#F6F1E7" } });
    expect(r.status).toBe(200);
    const [audit] = await db.sql<{ action: string; details: Record<string, unknown> }[]>`select action, details from audit_log where target_id = ${A.brandId} order by occurred_at desc limit 1`;
    expect(audit).toMatchObject({ action: "brands.update", details: { background_color: "#F6F1E7" } });
    const [ev] = await db.sql<{ payload: Record<string, unknown> }[]>`select payload from events where type = 'brand.updated' and aggregate_id = ${A.brandId} order by seq desc limit 1`;
    expect(ev?.payload).toMatchObject({ background_color: "#F6F1E7" });
  });

  it("is written to the audit log and the brand.updated event as null when it is cleared", async () => {
    // Fails if the stored colour is read only for a truthy background: a null sent then compares equal to "none stored".
    const created = await call<{ data: { id: string } }>("POST", "/v1/brands", { token: A.admin.token, body: { name: "Cleared", background_color: "#F6F1E7" } });
    const id = created.body.data.id;
    const r = await call<BrandBody>("PATCH", `/v1/brands/${id}`, { token: A.admin.token, body: { background_color: null } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const [audit] = await db.sql<{ details: Record<string, unknown> }[]>`select details from audit_log where action = 'brands.update' and target_id = ${id} order by occurred_at desc limit 1`;
    expect(audit?.details).toEqual({ background_color: null });
    const [ev] = await db.sql<{ payload: Record<string, unknown> }[]>`select payload from events where type = 'brand.updated' and aggregate_id = ${id} order by seq desc limit 1`;
    expect(ev?.payload).toEqual({ background_color: null });
  });

  it("is left out of the audit log and the event when a rename sends it back unchanged", async () => {
    const created = await call<{ data: { id: string } }>("POST", "/v1/brands", { token: A.admin.token, body: { name: "Audited", background_color: "#F6F1E7" } });
    const id = created.body.data.id;
    for (const [name, background_color] of [["Audited again", "#F6F1E7"], ["Audited lower", "#f6f1e7"]] as const) {
      const r = await call<BrandBody>("PATCH", `/v1/brands/${id}`, { token: A.admin.token, body: { name, background_color } });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      const [audit] = await db.sql<{ details: Record<string, unknown> }[]>`select details from audit_log where action = 'brands.update' and target_id = ${id} order by occurred_at desc limit 1`;
      expect(audit?.details).toEqual({ name });
      const [ev] = await db.sql<{ payload: Record<string, unknown> }[]>`select payload from events where type = 'brand.updated' and aggregate_id = ${id} order by seq desc limit 1`;
      expect(ev?.payload).toEqual({ name });
    }
    // Cleared when it was never set: also no change.
    const plain = await call<{ data: { id: string } }>("POST", "/v1/brands", { token: A.admin.token, body: { name: "Plain" } });
    await call("PATCH", `/v1/brands/${plain.body.data.id}`, { token: A.admin.token, body: { name: "Plain again", background_color: null } });
    const [audit] = await db.sql<{ details: Record<string, unknown> }[]>`select details from audit_log where action = 'brands.update' and target_id = ${plain.body.data.id} order by occurred_at desc limit 1`;
    expect(audit?.details).toEqual({ name: "Plain again" });
  });
});
