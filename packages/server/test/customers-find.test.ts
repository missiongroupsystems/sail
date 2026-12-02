import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "../src/modules.js";
import { buildApp, type App } from "../src/app.js";
import { api, freshDb, seedMerchant, type SeededMerchant, type TestDb } from "./helpers.js";

/** Finding customers in the back office: any part of a name, the mobile rule, and archived customers on asking. */
let db: TestDb;
let app: App;
let A: SeededMerchant;
let call: ReturnType<typeof api>["call"];
const ids = { another: randomUUID(), archived: randomUUID(), percent: randomUUID(), zara: randomUUID(), abe: randomUUID(), bo: randomUUID() };
type Found = { data: { id: string; name: string; archived: boolean }[] };

beforeAll(async () => {
  db = await freshDb();
  app = buildApp();
  call = api(app).call;
  A = await seedMerchant(db.sql, "Alpha");
  const t = A.manager.token;
  await call("PUT", "/v1/customers", { token: t, body: { id: ids.another, name: "Tess Another", mobile: "+6591234567" } });
  await call("PUT", "/v1/customers", { token: t, body: { id: ids.archived, name: "Old Regular", mobile: "+6598765432" } });
  await call("PUT", "/v1/customers", { token: t, body: { id: ids.archived, name: "Old Regular", archived: true } });
  await call("PUT", "/v1/customers", { token: t, body: { id: ids.percent, name: "Fifty%Off" } });
  for (const [id, name] of [[ids.abe, "Abe Zarb"], [ids.bo, "Bo Zara"], [ids.zara, "Zara Quill"]] as const) await call("PUT", "/v1/customers", { token: t, body: { id, name } });
});
afterAll(async () => db.drop());

const find = async (query: string) => {
  const r = await call<Found>("GET", `/v1/customers?${query}`, { token: A.manager.token });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.data.map((c) => c.id);
};

describe("customers.find", () => {
  it("matches any part of the name, not only its start", async () => {
    expect(await find("q=Another")).toEqual([ids.another]);
    expect(await find("q=ess%20ano")).toEqual([ids.another]);
    expect(await find("q=Tess")).toEqual([ids.another]);
  });

  it("lists names that start with the query first, then the rest by name, so a short page keeps the obvious match", async () => {
    expect(await find("q=zar")).toEqual([ids.zara, ids.abe, ids.bo]);
    expect(await find("q=zar&limit=1")).toEqual([ids.zara]);
  });

  it("lists archived customers only for a role that may archive and restore them; the live list stays open", async () => {
    const asServer = (query: string) => call<Found>("GET", `/v1/customers?${query}`, { token: A.server.token });
    expect((await asServer("q=Another")).status).toBe(200);
    expect((await asServer("q=Regular&include_archived=false")).status).toBe(200);
    const refused = await asServer("q=Regular&include_archived=true");
    expect(refused.status).toBe(403);
    const asCashier = await call<Found>("GET", "/v1/customers?q=Regular&include_archived=true", { token: A.cashier.token });
    expect(asCashier.status).toBe(200);
    expect(asCashier.body.data.map((c) => c.id)).toEqual([ids.archived]);
  });

  it("keeps the mobile rule: three or more digits match the number", async () => {
    expect(await find("q=4567")).toEqual([ids.another]);
    expect(await find("mobile=91234567")).toEqual([ids.another]);
  });

  it("takes % and _ as letters, not wildcards", async () => {
    expect(await find(`q=${encodeURIComponent("%")}`)).toEqual([ids.percent]);
    expect(await find(`q=${encodeURIComponent("_")}`)).toEqual([]);
  });

  it("leaves archived customers out unless asked, and then marks them archived", async () => {
    expect(await find("q=Regular")).toEqual([]);
    const r = await call<Found>("GET", "/v1/customers?q=Regular&include_archived=true", { token: A.manager.token });
    expect(r.body.data).toEqual([expect.objectContaining({ id: ids.archived, archived: true })]);
    // Restored, it is found again without asking.
    await call("PUT", "/v1/customers", { token: A.manager.token, body: { id: ids.archived, name: "Old Regular", archived: false } });
    expect(await find("q=Regular")).toEqual([ids.archived]);
  });
});
