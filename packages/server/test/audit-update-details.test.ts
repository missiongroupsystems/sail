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

  it("records an archive", async () => {
    expect((await call("PATCH", `/v1/printers/${printer}`, { token: A.admin.token, body: { archived: true } })).status).toBe(200);
    expect((await updates())[0]!.details).toEqual({ archived: true });
  });
});
