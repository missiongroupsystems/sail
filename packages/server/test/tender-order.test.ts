import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import "../src/modules.js";
import { buildApp, type App } from "../src/app.js";
import { api, freshDb, seedMerchant, type SeededMerchant, type TestDb } from "./helpers.js";

/**
 * A payment method's `sort` on a save is its place among the merchant's live methods (0 first). Saving a place
 * renumbers the live methods 0..n-1 in that order, so stored numbers are dense and unique from then on.
 */
let db: TestDb;
let app: App;
let A: SeededMerchant;
let call: ReturnType<typeof api>["call"];
type Tender = { id: string; name: string; sort: number; archived: boolean };
const ids = { cash: randomUUID(), card: randomUUID(), voucher: randomUUID(), room: randomUUID(), old: randomUUID() };

beforeAll(async () => {
  db = await freshDb();
  app = buildApp();
  call = api(app).call;
  A = await seedMerchant(db.sql, "Alpha");
});
afterAll(async () => db.drop());

/** Stored numbers with gaps and a repeat, as imports, the dev seed and archiving leave them. */
beforeEach(async () => {
  await db.sql`delete from tender_types where merchant_id = ${A.merchantId}`;
  const rows: [string, string, number, boolean][] = [
    [ids.cash, "Cash", 0, false],
    [ids.card, "Card", 10, false],
    [ids.old, "Old", 11, true],
    [ids.voucher, "Voucher", 11, false],
    [ids.room, "Room", 11, false],
  ];
  for (const [id, name, sort, archived] of rows) {
    await db.sql`insert into tender_types (id, merchant_id, name, sort, archived_at) values (${id}, ${A.merchantId}, ${name}, ${sort}, ${archived ? new Date() : null})`;
  }
});

const list = async () => {
  const r = await call<{ data: Tender[] }>("GET", "/v1/tender-types?include_archived=true", { token: A.admin.token });
  expect(r.status).toBe(200);
  return r.body.data;
};
const live = async () => (await list()).filter((t) => !t.archived).map((t) => [t.name, t.sort]);
const patch = async (id: string, body: Record<string, unknown>) => {
  const r = await call("PATCH", `/v1/tender-types/${id}`, { token: A.admin.token, body });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};

describe("tender_types: a saved place", () => {
  it("moves a method up and renumbers the live methods 0..n-1", async () => {
    await patch(ids.voucher, { sort: 0 });
    expect(await live()).toEqual([["Voucher", 0], ["Cash", 1], ["Card", 2], ["Room", 3]]);
  });

  it("moves a method down", async () => {
    await patch(ids.cash, { sort: 2 });
    expect(await live()).toEqual([["Card", 0], ["Room", 1], ["Cash", 2], ["Voucher", 3]]);
  });

  it("clamps a place beyond the last to the last", async () => {
    await patch(ids.card, { sort: 99 });
    expect(await live()).toEqual([["Cash", 0], ["Room", 1], ["Voucher", 2], ["Card", 3]]);
  });

  it("changes nothing on an unchanged place", async () => {
    // Card is second (Cash 0, Card 10, Room 11, Voucher 11): saving place 1 leaves every stored number as it was.
    const audits = async () => (await db.sql`select 1 from audit_log where merchant_id = ${A.merchantId} and action = 'tender_types.update'`).length;
    const before = await audits();
    await patch(ids.card, { sort: 1, name: "Card" });
    expect(await live()).toEqual([["Cash", 0], ["Card", 10], ["Room", 11], ["Voucher", 11]]);
    expect(await audits()).toBe(before);
  });

  it("places a new method and leaves an archived one alone", async () => {
    const r = await call("POST", "/v1/tender-types", { token: A.admin.token, body: { name: "House", sort: 1 } });
    expect(r.status).toBe(201);
    expect(await live()).toEqual([["Cash", 0], ["House", 1], ["Card", 2], ["Room", 3], ["Voucher", 4]]);
    expect((await list()).find((t) => t.id === ids.old)?.sort).toBe(11);
  });
});
