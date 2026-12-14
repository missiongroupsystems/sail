import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "../src/modules.js";
import { buildApp } from "../src/app.js";
import { localSubject } from "../src/auth/identity.js";
import { api, backOfficeSession, freshDb, seedMerchant, type SeededMerchant, type TestDb } from "./helpers.js";

/**
 * Floor decor: shapes (walls, the bar, plants) on an area's plan. Read and written as tables are (Admin writes, staff read), scoped to
 * the merchant and the outlets a person may see, and shown on the POS floor behind the tables while live.
 */

type Decor = { id: string; outlet_id: string; area_id: string; kind: string; label: string | null; x: number; y: number; w: number; h: number; archived: boolean };

let db: TestDb;
let A: SeededMerchant;
let B: SeededMerchant;
let call: ReturnType<typeof api>["call"];
/** An Admin of merchant A who may see outlet 2 only. */
let outlet2Admin: string;
/** An agent with the widest role and the read and config toolsets; a paired station, and its Server's PIN session on it. */
let agent: string;
let station: string;
let stationServer: string;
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
  const identity = await call<{ data: { credential: string } }>("POST", "/v1/agent-identities", { token: A.admin.token, body: { name: "Floor reader", role: "admin", toolsets: ["pos.read", "config.author"], risk_ceiling: "T2" } });
  agent = (await call<{ data: { agent_token: string } }>("POST", "/v1/agent-sessions", { body: { credential: identity.body.data.credential }, idempotencyKey: null })).body.data.agent_token;
  const stationId = randomUUID();
  await call("POST", "/v1/stations", { token: A.admin.token, body: { id: stationId, outlet_id: A.outletId, brand_id: A.brandId, name: "Floor" } });
  const code = await call<{ data: { code: string } }>("POST", `/v1/stations/${stationId}/pairing-code`, { token: A.admin.token, body: {} });
  station = (await call<{ data: { station_token: string } }>("POST", "/v1/stations/pair", { body: { code: code.body.data.code, device_label: "iPad" }, idempotencyKey: null })).body.data.station_token;
  stationServer = (await call<{ data: { session_token: string } }>("POST", "/v1/stations/sessions", { token: station, body: { pin: "444444" } })).body.data.session_token;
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
    // Its creation is recorded with what it is and where, as a table's is with its name.
    const [created] = await db.sql<{ details: Record<string, unknown> }[]>`select details from audit_log where action = 'decor.create' and target_id = ${id}`;
    expect(created?.details).toEqual({ kind: "bar", area_id: area1, label: "Bar" });
    const events = await db.sql<{ type: string }[]>`select type from events where aggregate_id = ${id} order by seq`;
    expect(events.map((e) => e.type)).toEqual(["decor.created", "decor.updated", "decor.updated"]);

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

  it("refuses what is not a short shape on the outlet's own area", async () => {
    const t = A.admin.token;
    // A plant is one of the kinds; a kind the register does not know is refused.
    expect((await add(t, { outlet_id: A.outletId, area_id: area1, kind: "plant" })).status).toBe(201);
    expect((await add(t, { outlet_id: A.outletId, area_id: area1, kind: "sofa" })).status).toBe(400);
    expect((await add(t, { outlet_id: A.outletId, area_id: area1, kind: "wall", label: "x".repeat(25) })).status).toBe(400);
    expect((await add(t, { outlet_id: A.outletId, area_id: area1, kind: "wall", w: 0 })).status).toBe(400);
    // A change is held to the same rules, and leaves the rectangle as it was.
    const made = (await add(t, { outlet_id: A.outletId, area_id: area1, kind: "wall", label: "Kept", x: 2, w: 3 })).body.data;
    for (const body of [{ w: 0 }, { h: 0 }, { x: -1 }, { y: -1 }, { label: "x".repeat(25) }, { label: "   " }]) {
      const res = await call<{ code?: string }>("PATCH", `/v1/decor/${made.id}`, { token: t, body });
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.code).toBe("validation");
    }
    const [row] = await db.sql<{ x: number; w: number; label: string }[]>`select x, w, label from floor_decor where id = ${made.id}`;
    expect(row).toEqual({ x: 2, w: 3, label: "Kept" });
    // Within the first 100 by 100 cells: one stray far away would make every station's floor thousands of cells wide.
    expect((await add(t, { outlet_id: A.outletId, area_id: area1, kind: "wall", x: 98, y: 99, w: 2, h: 1 })).status).toBe(201);
    for (const body of [{ x: 9000 }, { x: 99 }, { x: 50, w: 51 }, { y: 99, h: 2 }, { w: 101 }, { h: 101 }]) {
      const res = await add(t, { outlet_id: A.outletId, area_id: area1, kind: "wall", ...body });
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.code).toBe("validation");
    }
    // A create sends place and size together, so its refusal names the size, as a change that sent the size does.
    for (const [body, field] of [[{ x: 50, w: 60 }, "w"], [{ y: 50, h: 60 }, "h"]] as const) {
      const res = await add(t, { outlet_id: A.outletId, area_id: area1, kind: "wall", ...body });
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.details?.field, JSON.stringify(body)).toBe(field);
    }
    // A change is held to it with the stored size or place: x 97 with the stored w of 3 ends on 100; x 98 would not.
    expect((await call("PATCH", `/v1/decor/${made.id}`, { token: t, body: { x: 97 } })).status).toBe(200);
    // The refusal of a far edge names the field the change sent: its size when it sent the size, so a wider w is not
    // blamed on x. (y 100 is refused by the schema alone.)
    for (const [body, field] of [[{ x: 98 }, "x"], [{ w: 4 }, "w"], [{ y: 100 }, null], [{ y: 99, h: 2 }, "h"]] as const) {
      const res = await call<{ code?: string; details?: { field?: string } }>("PATCH", `/v1/decor/${made.id}`, { token: t, body });
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.code).toBe("validation");
      if (field) expect(res.body.details?.field, JSON.stringify(body)).toBe(field);
    }
    const [bounded] = await db.sql<{ x: number; y: number; w: number; h: number }[]>`select x, y, w, h from floor_decor where id = ${made.id}`;
    expect(bounded).toEqual({ x: 97, y: 0, w: 3, h: 1 });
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

  it("an agent reads it and cannot write it, nor can its database role", async () => {
    const made = (await add(A.admin.token, { outlet_id: A.outletId, area_id: area1, kind: "counter" })).body.data;
    const list = await call<{ data: Decor[] }>("GET", `/v1/decor?outlet_id=${A.outletId}`, { token: agent });
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    expect(list.body.data.map((d) => d.id)).toContain(made.id);
    expect((await add(agent, { outlet_id: A.outletId, area_id: area1, kind: "wall" })).status).toBe(403);
    expect((await call("PATCH", `/v1/decor/${made.id}`, { token: agent, body: { x: 5 } })).status).toBe(403);
    // Migration 0017: no agent writes to configuration tables. The role may read only, and its policy is for reads.
    const grants = await db.sql<{ privilege_type: string }[]>`select privilege_type from information_schema.role_table_grants where grantee = 'app_agent' and table_name = 'floor_decor' order by 1`;
    expect(grants.map((g) => g.privilege_type)).toEqual(["SELECT"]);
    const policies = await db.sql<{ cmd: string }[]>`select cmd from pg_policies where tablename = 'floor_decor' and 'app_agent' = any (roles)`;
    expect(policies.map((p) => p.cmd)).toEqual(["SELECT"]);
    const [row] = await db.sql<{ x: number }[]>`select x from floor_decor where id = ${made.id}`;
    expect(row!.x).toBe(0);
  });

  it("the guest database role has no privileges on it: the guest app draws no floor plan", async () => {
    const grants = await db.sql<{ privilege_type: string }[]>`select privilege_type from information_schema.role_table_grants where grantee = 'app_guest' and table_name = 'floor_decor'`;
    expect(grants).toEqual([]);
    const [any] = await db.sql<{ ok: boolean }[]>`select has_table_privilege('app_guest', 'floor_decor', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') as ok`;
    expect(any!.ok).toBe(false);
  });

  it("a station reads it and cannot write it", async () => {
    const made = (await add(A.admin.token, { outlet_id: A.outletId, area_id: area1, kind: "wall", label: "Pass" })).body.data;
    const floor = await call<{ data: { decor: { id: string }[] } }>("GET", `/v1/outlets/${A.outletId}/floor`, { token: stationServer });
    expect(floor.status, JSON.stringify(floor.body)).toBe(200);
    expect(floor.body.data.decor.map((d) => d.id)).toContain(made.id);
    const list = await call<{ data: Decor[] }>("GET", `/v1/decor?outlet_id=${A.outletId}`, { token: stationServer });
    expect(list.status).toBe(200);
    expect(list.body.data.map((d) => d.id)).toContain(made.id);
    for (const token of [station, stationServer]) {
      expect((await add(token, { outlet_id: A.outletId, area_id: area1, kind: "wall" })).status).toBe(403);
      expect((await call("PATCH", `/v1/decor/${made.id}`, { token, body: { x: 5 } })).status).toBe(403);
    }
    const [row] = await db.sql<{ x: number }[]>`select x from floor_decor where id = ${made.id}`;
    expect(row!.x).toBe(0);
  });

  it("the database holds its kind, place and text, whatever writes it", async () => {
    const row = (over: Record<string, unknown>) => ({ merchant_id: A.merchantId, outlet_id: A.outletId, area_id: area1, kind: "wall", ...over });
    const insert = (over: Record<string, unknown>) => db.sql`insert into floor_decor ${db.sql(row(over))}`.then(() => "ok", (e: { constraint_name?: string }) => e.constraint_name);
    expect(await insert({})).toBe("ok");
    expect(await insert({ kind: "plant" })).toBe("ok");
    expect(await insert({ kind: "sofa" })).toBe("floor_decor_kind");
    // The same bounds as the API: within the first 100 by 100 cells (x + w and y + h at most 100), w and h at least 1.
    expect(await insert({ x: 98, y: 99, w: 2, h: 1 })).toBe("ok");
    expect(await insert({ x: 0, y: 0, w: 100, h: 100 })).toBe("ok");
    for (const bad of [{ x: -1 }, { y: -1 }, { w: 0 }, { h: 0 }, { x: 99, w: 2 }, { y: 100, h: 1 }, { w: 101 }, { h: 101 }, { x: 9000 }])
      expect(await insert(bad), JSON.stringify(bad)).toBe("floor_decor_geometry");
    expect(await insert({ label: "" })).toBe("floor_decor_label");
    expect(await insert({ label: "x".repeat(25) })).toBe("floor_decor_label");
    expect(await insert({ label: "x".repeat(24) })).toBe("ok");
  });
});
