import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "../src/modules.js";
import { buildApp } from "../src/app.js";
import { localSubject } from "../src/auth/identity.js";
import { api, backOfficeSession, freshDb, seedMerchant, type SeededMerchant, type TestDb } from "./helpers.js";

/**
 * Floor decor: plain rectangles on an area's plan. Read and written as tables are (Admin writes, staff read), scoped to
 * the merchant and the outlets a person may see, and shown on the POS floor behind the tables while live.
 */

type Decor = { id: string; outlet_id: string; area_id: string; kind: string; label: string | null; x: number; y: number; w: number; h: number; archived: boolean };

let db: TestDb;
let A: SeededMerchant;
let B: SeededMerchant;
let call: ReturnType<typeof api>["call"];
/** An Admin of merchant A who may see outlet 2 only. */
let outlet2Admin: string;
const area1 = randomUUID();
const area2 = randomUUID();
const areaB = randomUUID();

beforeAll(async () => {
  db = await freshDb();
  call = api(buildApp()).call;
  A = await seedMerchant(db.sql, "Decor Alpha");
  B = await seedMerchant(db.sql, "Decor Bravo");
  const id = randomUUID();
  await db.sql`insert into staff (id, merchant_id, name, email, auth_subject, role, outlet_ids) values (${id}, ${A.merchantId}, 'Oli Outlet Admin', ${`oli@${A.merchantId.slice(0, 8)}.test`}, ${localSubject(id)}, 'admin', ${[A.outlet2Id]})`;
  outlet2Admin = await backOfficeSession(db.sql, A.merchantId, id);
  await call("POST", "/v1/areas", { token: A.admin.token, body: { id: area1, outlet_id: A.outletId, name: "Main" } });
  await call("POST", "/v1/areas", { token: A.admin.token, body: { id: area2, outlet_id: A.outlet2Id, name: "Terrace" } });
  await call("POST", "/v1/areas", { token: B.admin.token, body: { id: areaB, outlet_id: B.outletId, name: "Main" } });
}, 120_000);
afterAll(async () => db.drop());

const add = (token: string, body: Record<string, unknown>) => call<{ data: Decor; code?: string; details?: { field?: string } }>("POST", "/v1/decor", { token, body });

describe("floor decor", () => {
  it("is added, read, moved, resized, relabelled and deleted like a table", async () => {
    const t = A.admin.token;
    const made = await add(t, { outlet_id: A.outletId, area_id: area1, kind: "bar", label: "Bar", x: 1, y: 2, w: 6, h: 2 });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const id = made.body.data.id;
    expect(made.body.data).toEqual({ id, outlet_id: A.outletId, area_id: area1, kind: "bar", label: "Bar", x: 1, y: 2, w: 6, h: 2, archived: false });
    // Defaults: a 2 by 1 rectangle at the corner, without text.
    const plain = await add(t, { outlet_id: A.outletId, area_id: area1, kind: "pillar" });
    expect(plain.body.data).toMatchObject({ label: null, x: 0, y: 0, w: 2, h: 1 });

    const list = await call<{ data: Decor[] }>("GET", `/v1/decor?outlet_id=${A.outletId}&area_id=${area1}`, { token: A.server.token });
    expect(list.status).toBe(200);
    expect(list.body.data.map((d) => d.id).sort()).toEqual([id, plain.body.data.id].sort());

    const moved = await call<{ data: Decor }>("PATCH", `/v1/decor/${id}`, { token: t, body: { x: 4, y: 5, w: 3, h: 1, label: "  Counter  " } });
    expect(moved.status).toBe(200);
    expect(moved.body.data).toMatchObject({ x: 4, y: 5, w: 3, h: 1, label: "Counter", kind: "bar" });
    const cleared = await call<{ data: Decor }>("PATCH", `/v1/decor/${id}`, { token: t, body: { label: null } });
    expect(cleared.body.data.label).toBeNull();
    const [audit] = await db.sql<{ details: Record<string, unknown> }[]>`select details from audit_log where action = 'decor.update' and target_id = ${id} order by occurred_at desc limit 1`;
    expect(audit?.details).toEqual({ label: null });

    const gone = await call<{ data: Decor }>("PATCH", `/v1/decor/${id}`, { token: t, body: { archived: true } });
    expect(gone.body.data.archived).toBe(true);
    const after = await call<{ data: Decor[] }>("GET", `/v1/decor?outlet_id=${A.outletId}`, { token: t });
    expect(after.body.data.map((d) => d.id)).toEqual([plain.body.data.id]);
  });

  it("is on the POS floor snapshot while live, in its area", async () => {
    const t = A.admin.token;
    const wall = (await add(t, { outlet_id: A.outletId, area_id: area1, kind: "wall", label: "Kitchen", x: 0, y: 0, w: 8, h: 1 })).body.data;
    const old = (await add(t, { outlet_id: A.outletId, area_id: area1, kind: "counter" })).body.data;
    await call("PATCH", `/v1/decor/${old.id}`, { token: t, body: { archived: true } });
    const floor = await call<{ data: { decor: { id: string; area_id: string; kind: string; label: string | null; x: number; y: number; w: number; h: number }[] } }>("GET", `/v1/outlets/${A.outletId}/floor`, { token: A.cashier.token });
    expect(floor.status).toBe(200);
    expect(floor.body.data.decor).toContainEqual({ id: wall.id, area_id: area1, kind: "wall", label: "Kitchen", x: 0, y: 0, w: 8, h: 1 });
    expect(floor.body.data.decor.map((d) => d.id)).not.toContain(old.id);
    // Another outlet's plan does not carry it.
    const other = await call<{ data: { decor: unknown[] } }>("GET", `/v1/outlets/${A.outlet2Id}/floor`, { token: A.admin.token });
    expect(other.body.data.decor.map((d) => (d as { id: string }).id)).not.toContain(wall.id);
  });

  it("refuses what is not a short rectangle on the outlet's own area", async () => {
    const t = A.admin.token;
    expect((await add(t, { outlet_id: A.outletId, area_id: area1, kind: "plant" })).status).toBe(400);
    expect((await add(t, { outlet_id: A.outletId, area_id: area1, kind: "wall", label: "x".repeat(25) })).status).toBe(400);
    expect((await add(t, { outlet_id: A.outletId, area_id: area1, kind: "wall", w: 0 })).status).toBe(400);
    // An area of another outlet, or of another merchant, is refused as an unknown one is.
    const otherOutlet = await add(t, { outlet_id: A.outletId, area_id: area2, kind: "wall" });
    expect(otherOutlet.status).toBe(400);
    expect(otherOutlet.body.code).toBe("validation");
    const otherMerchant = await add(t, { outlet_id: A.outletId, area_id: areaB, kind: "wall" });
    expect(otherMerchant.status).toBe(400);
    expect(JSON.stringify(otherMerchant.body)).not.toContain(areaB);
  });

  it("needs an Admin to write, as tables do", async () => {
    const made = (await add(A.admin.token, { outlet_id: A.outletId, area_id: area1, kind: "wall" })).body.data;
    expect((await add(A.manager.token, { outlet_id: A.outletId, area_id: area1, kind: "wall" })).status).toBe(403);
    expect((await call("PATCH", `/v1/decor/${made.id}`, { token: A.manager.token, body: { x: 3 } })).status).toBe(403);
    expect((await call("GET", `/v1/decor/${made.id}`, { token: A.server.token })).status).toBe(200);
  });

  it("another merchant can neither read nor write it", async () => {
    const made = (await add(A.admin.token, { outlet_id: A.outletId, area_id: area1, kind: "counter", label: "Pass" })).body.data;
    expect((await call("GET", `/v1/decor/${made.id}`, { token: B.admin.token })).status).toBe(404);
    expect((await call("PATCH", `/v1/decor/${made.id}`, { token: B.admin.token, body: { x: 9 } })).status).toBe(404);
    expect((await call("PATCH", `/v1/decor/${made.id}`, { token: B.admin.token, body: { archived: true } })).status).toBe(404);
    expect((await call("GET", `/v1/decor?outlet_id=${A.outletId}`, { token: B.admin.token })).status).toBe(404);
    const theirs = await call<{ data: Decor[] }>("GET", "/v1/decor", { token: B.admin.token });
    expect(theirs.body.data.map((d) => d.id)).not.toContain(made.id);
    // Into another merchant's outlet, even naming its own area.
    expect((await add(B.admin.token, { outlet_id: A.outletId, area_id: areaB, kind: "wall" })).status).toBe(404);
    const [row] = await db.sql<{ x: number; archived_at: Date | null }[]>`select x, archived_at from floor_decor where id = ${made.id}`;
    expect(row).toEqual({ x: 0, archived_at: null });
  });

  it("a person scoped to another outlet can neither read nor write it", async () => {
    const made = (await add(A.admin.token, { outlet_id: A.outletId, area_id: area1, kind: "pillar" })).body.data;
    expect((await call("GET", `/v1/decor/${made.id}`, { token: outlet2Admin })).status).toBe(404);
    expect((await call("PATCH", `/v1/decor/${made.id}`, { token: outlet2Admin, body: { w: 4 } })).status).toBe(404);
    expect((await call("GET", `/v1/decor?outlet_id=${A.outletId}`, { token: outlet2Admin })).status).toBe(404);
    const all = await call<{ data: Decor[] }>("GET", "/v1/decor", { token: outlet2Admin });
    expect(all.body.data.every((d) => d.outlet_id === A.outlet2Id)).toBe(true);
    expect((await add(outlet2Admin, { outlet_id: A.outletId, area_id: area1, kind: "wall" })).status).toBe(404);
    // Its own outlet works.
    expect((await add(outlet2Admin, { outlet_id: A.outlet2Id, area_id: area2, kind: "wall" })).status).toBe(201);
    const [row] = await db.sql<{ w: number }[]>`select w from floor_decor where id = ${made.id}`;
    expect(row!.w).toBe(2);
  });
});
