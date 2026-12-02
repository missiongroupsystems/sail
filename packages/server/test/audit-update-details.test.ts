import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "../src/modules.js";
import { buildApp, type App } from "../src/app.js";
import { api, freshDb, seedMerchant, type SeededMerchant, type TestDb } from "./helpers.js";

/** A save from a sheet sends every field: the audit keeps what changed, and nothing for a save that changed nothing (user test T4 #10). */
let db: TestDb;
let app: App;
let A: SeededMerchant;
let call: ReturnType<typeof api>["call"];
type Entry = { action: string; target_id: string | null; details: Record<string, unknown> };
const printer = randomUUID();

beforeAll(async () => {
  db = await freshDb();
  app = buildApp();
  call = api(app).call;
  A = await seedMerchant(db.sql, "Alpha");
  expect((await call("POST", "/v1/printers", { token: A.admin.token, body: { id: printer, outlet_id: A.outletId, name: "Kitchen", ip: "10.0.0.1", include_tags: ["hot"] } })).status).toBe(201);
});
afterAll(async () => {
  await db.drop();
});

const updates = async () => (await call<{ data: Entry[] }>("GET", "/v1/audit?action=printers.update&limit=50", { token: A.admin.token })).body.data.filter((a) => a.target_id === printer);

describe("audited updates", () => {
  it("records nothing for a save that changed nothing", async () => {
    const res = await call("PATCH", `/v1/printers/${printer}`, { token: A.admin.token, body: { name: "Kitchen", ip: "10.0.0.1", port: 9100, include_tags: ["hot"], copies: 1 } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await updates()).toEqual([]);
  });

  it("records only the fields that changed", async () => {
    const res = await call("PATCH", `/v1/printers/${printer}`, { token: A.admin.token, body: { name: "Hot kitchen", ip: "10.0.0.1", port: 9100, include_tags: ["hot", "grill"], copies: 1 } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const [entry, ...more] = await updates();
    expect(more).toEqual([]);
    expect(entry!.details).toEqual({ name: "Hot kitchen", include_tags: ["hot", "grill"] });
  });

  it("audits a save that reverts a change committed while it was being made", async () => {
    // A reads name X; B saves name Y and commits; A saves name X. A replaces Y, so its change is audited.
    const id = randomUUID();
    expect((await call("POST", "/v1/printers", { token: A.admin.token, body: { id, outlet_id: A.outletId, name: "Pass", ip: "10.0.0.2" } })).status).toBe(201);
    let saveA: Promise<{ status: number }> | undefined;
    await db.sql.begin(async (b) => {
      await b`update printers set name = 'Grill' where id = ${id}`;
      saveA = call("PATCH", `/v1/printers/${id}`, { token: A.admin.token, body: { name: "Pass", ip: "10.0.0.2" } });
      // B commits once A is waiting on the row B holds.
      for (let i = 0; i < 200; i++) {
        const [w] = await db.sql<{ n: number }[]>`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`;
        if (w!.n > 0) break;
        await new Promise((r) => setTimeout(r, 10));
      }
    });
    expect((await saveA!).status).toBe(200);
    const entries = (await call<{ data: Entry[] }>("GET", "/v1/audit?action=printers.update&limit=50", { token: A.admin.token })).body.data.filter((a) => a.target_id === id);
    expect(entries.map((e) => e.details)).toEqual([{ name: "Pass" }]);
  });

  it("records an archive", async () => {
    expect((await call("PATCH", `/v1/printers/${printer}`, { token: A.admin.token, body: { archived: true } })).status).toBe(200);
    expect((await updates())[0]!.details).toEqual({ archived: true });
  });
});
