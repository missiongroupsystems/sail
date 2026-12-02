import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "../src/modules.js";
import { buildApp, type App } from "../src/app.js";
import { api, freshDb, seedMerchant, type SeededMerchant, type TestDb } from "./helpers.js";

/** Changes › Show older entries: the cursor the register hands back reads the next page (user test T4 #1). */
let db: TestDb;
let app: App;
let A: SeededMerchant;
let call: ReturnType<typeof api>["call"];
type Page = { data: { id: string; occurred_at: string }[]; next_cursor: string | null };

beforeAll(async () => {
  db = await freshDb();
  app = buildApp();
  call = api(app).call;
  A = await seedMerchant(db.sql, "Alpha");
});
afterAll(async () => {
  await db.drop();
});

describe("audit paging", () => {
  it("reads every entry once across pages, including entries written at the same instant", async () => {
    // Twelve entries, four of them sharing one timestamp (one transaction writes several entries with the same now()).
    const at = "2026-05-01T09:00:00.123456Z";
    const rows = Array.from({ length: 12 }, (_, i) => ({ id: randomUUID(), at: i < 4 ? at : `2026-05-01T08:${String(10 + i).padStart(2, "0")}:00.000789Z` }));
    for (const r of rows) {
      await db.sql`insert into audit_log (id, merchant_id, occurred_at, actor_type, actor_id, action, target_kind) values (${r.id}, ${A.merchantId}, ${r.at}, 'staff', 'x', 'products.update', 'paging-test')`;
    }
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 10; i++) {
      const q: string = `/v1/audit?target_kind=paging-test&limit=3${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
      const res = await call<Page>("GET", q, { token: A.admin.token });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      seen.push(...res.body.data.map((d) => d.id));
      cursor = res.body.next_cursor;
      if (!cursor) break;
    }
    expect(seen.length).toBe(12);
    expect(new Set(seen)).toEqual(new Set(rows.map((r) => r.id)));
  });

  it("refuses a cursor it did not issue with a 400, not a 500", async () => {
    const res = await call("GET", "/v1/audit?cursor=not-a-cursor", { token: A.admin.token });
    expect(res.status).toBe(400);
  });

  it("refuses a cursor past any real timestamp with a 400: no bigint overflow or 'timestamp out of range'", async () => {
    const id = randomUUID();
    const hostile = [
      `9999999999999999999_${id}`, // beyond bigint
      `9223372036854775807_${id}`, // bigint's largest: out of the timestamp range
      `999999999999999999_${id}`, // 18 digits: about the year 31,700
      `99999999999999999_${id}`, // 17 digits: about the year 5100
      `${"0".repeat(40)}1_${id}`, // padded
    ];
    for (const cursor of hostile) {
      const res = await call("GET", `/v1/audit?cursor=${encodeURIComponent(cursor)}`, { token: A.admin.token });
      expect(res.status, `${cursor}: ${JSON.stringify(res.body)}`).toBe(400);
    }
  });
});
