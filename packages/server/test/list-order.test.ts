import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "../src/modules.js";
import { buildApp } from "../src/app.js";
import { api, freshDb, seedMerchant, type SeededMerchant, type TestDb } from "./helpers.js";

/** Lists that order by a name or a time end on the id, so rows that tie come back in one order however they were stored. */
let db: TestDb;
let A: SeededMerchant;
let call: ReturnType<typeof api>["call"];

beforeAll(async () => {
  db = await freshDb();
  call = api(buildApp()).call;
  A = await seedMerchant(db.sql, "Alpha");
});
afterAll(async () => db.drop());

const ids = (n: number) => Array.from({ length: n }, () => randomUUID()).sort();

describe("lists whose order key ties", () => {
  it("the floor lists two tables of the same name by id, whatever order they were added in", async () => {
    const [area] = await db.sql<{ id: string }[]>`insert into areas (merchant_id, outlet_id, name) values (${A.merchantId}, ${A.outletId}, 'Tie') returning id`;
    const [low, mid, high] = ids(3);
    // Stored highest id first, so a read without the tie-break tends to return them in the opposite order.
    for (const id of [high!, low!, mid!]) await db.sql`insert into tables (id, merchant_id, outlet_id, area_id, name) values (${id}, ${A.merchantId}, ${A.outletId}, ${area!.id}, 'Same name')`;
    const r = await call<{ data: { tables: { id: string; name: string }[] } }>("GET", `/v1/outlets/${A.outletId}/floor`, { token: A.admin.token });
    expect(r.status).toBe(200);
    expect(r.body.data.tables.filter((t) => t.name === "Same name").map((t) => t.id)).toEqual([low, mid, high]);
  });
});
