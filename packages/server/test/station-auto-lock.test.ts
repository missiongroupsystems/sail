import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TestDb } from "./helpers.js";
import { bootWorld, type Call, type World } from "./world.js";

/**
 * A station's own auto-lock: seconds without a touch before its POS locks, 0 for after each order, null for the
 * register's idle limit (PIN_SESSION_IDLE_SECONDS, 900 here), which stays the ceiling.
 */
let db: TestDb;
let call: Call;
let w: World;

beforeAll(async () => {
  ({ db, call, w } = await bootWorld());
});
afterAll(async () => db.drop());

type St = { data: { id: string; auto_lock_seconds: number | null } };
const create = (body: Record<string, unknown>) => call<St>("POST", "/v1/stations", { token: w.m.admin.token, body: { id: randomUUID(), outlet_id: w.m.outletId, name: "Till", ...body } });
const update = (id: string, body: Record<string, unknown>) => call<St & { code?: string }>("PATCH", `/v1/stations/${id}`, { token: w.m.admin.token, body });

describe("a station's auto-lock", () => {
  it("is null by default, so the register's idle limit applies", async () => {
    const res = await create({});
    expect(res.status).toBe(201);
    expect(res.body.data.auto_lock_seconds).toBeNull();
  });

  it("is set on create and changed, cleared and kept on update", async () => {
    const created = await create({ auto_lock_seconds: 180 });
    expect(created.body.data.auto_lock_seconds).toBe(180);
    const id = created.body.data.id;
    expect((await update(id, { auto_lock_seconds: 0 })).body.data.auto_lock_seconds).toBe(0);
    // Another change leaves it as it was.
    expect((await update(id, { name: "Front till" })).body.data.auto_lock_seconds).toBe(0);
    expect((await update(id, { auto_lock_seconds: null })).body.data.auto_lock_seconds).toBeNull();
    const listed = await call<{ data: { id: string; auto_lock_seconds: number | null }[] }>("GET", `/v1/outlets/${w.m.outletId}/stations`, { token: w.m.admin.token });
    expect(listed.body.data.find((s) => s.id === id)?.auto_lock_seconds).toBeNull();
  });

  it("is 0, or from 15 seconds up to the register's idle limit", async () => {
    for (const ok of [0, 15, 30, 900]) expect((await create({ auto_lock_seconds: ok })).status, `${ok}`).toBe(201);
    for (const bad of [-1, 1, 14, 901, 1.5]) expect((await create({ auto_lock_seconds: bad })).status, `${bad}`).toBe(400);
    const id = (await create({})).body.data.id;
    const refused = await update(id, { auto_lock_seconds: 3600 });
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe("validation");
    expect((await update(id, { auto_lock_seconds: 5 })).status).toBe(400);
  });

  it("comes to the iPad at sign-in with the station, beside the register's idle limit", async () => {
    const id = (await create({ auto_lock_seconds: 30 })).body.data.id;
    const code = (await call<{ data: { code: string } }>("POST", `/v1/stations/${id}/pairing-code`, { token: w.m.admin.token, body: {} })).body.data.code;
    const device = (await call<{ data: { station_token: string } }>("POST", "/v1/stations/pair", { body: { code, device_label: "iPad" }, idempotencyKey: null })).body.data.station_token;
    const session = await call<{ data: { station: { auto_lock_seconds: number | null }; expires_in_seconds: number } }>("POST", "/v1/stations/sessions", { token: device, body: { pin: "333333" } });
    expect(session.status).toBe(201);
    expect(session.body.data.station.auto_lock_seconds).toBe(30);
    expect(session.body.data.expires_in_seconds).toBe(900);
  });
});
