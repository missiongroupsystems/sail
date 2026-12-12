import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TestDb } from "./helpers.js";
import { bootWorld, type Call, type World } from "./world.js";

/** The orders list by a range of business dates: inclusive, newest first, and refused when the range runs backwards. */
let db: TestDb;
let w: World;
let call: Call;
type Snap = { id: string; business_date: string };
const byDate: Record<string, string[]> = {};

beforeAll(async () => {
  ({ db, call, w } = await bootWorld());
  // Two orders on each of four business dates, the later one of a day opened later.
  for (const [day, date] of ["2026-03-01", "2026-03-02", "2026-03-03", "2026-03-04"].entries()) {
    for (const n of [0, 1]) {
      const o = await call<{ data: Snap }>("POST", "/v1/orders", { token: w.pins.cashier, body: { order_id: randomUUID(), order_type: "takeaway", takeaway_ref: "R", outlet_id: w.m.outletId, brand_id: w.m.brandId } });
      expect(o.status, JSON.stringify(o.body)).toBe(201);
      const openedAt = new Date(Date.UTC(2026, 2, 1 + day, 12, n * 10)).toISOString();
      await db.sql`update orders set business_date = ${date}, opened_at = ${openedAt}, ready_by = null where id = ${o.body.data.id}`;
      (byDate[date] ??= []).push(o.body.data.id);
    }
  }
}, 120_000);
afterAll(async () => db.drop());

const list = (query: string) => call<{ data: Snap[] }>("GET", `/v1/outlets/${w.m.outletId}/orders?${query}`, { token: w.m.admin.token });

describe("orders.list by a range of business dates", () => {
  it("includes both ends and lists the newest first", async () => {
    const r = await list("business_date_from=2026-03-02&business_date_to=2026-03-03");
    expect(r.status).toBe(200);
    expect(r.body.data.map((o) => o.id)).toEqual([byDate["2026-03-03"]![1], byDate["2026-03-03"]![0], byDate["2026-03-02"]![1], byDate["2026-03-02"]![0]]);
  });

  it("takes either end alone", async () => {
    expect((await list("business_date_from=2026-03-04")).body.data.map((o) => o.business_date)).toEqual(["2026-03-04", "2026-03-04"]);
    expect((await list("business_date_to=2026-03-01")).body.data.map((o) => o.business_date)).toEqual(["2026-03-01", "2026-03-01"]);
  });

  it("drops the oldest when the range holds more than the limit", async () => {
    const r = await list("business_date_from=2026-03-01&business_date_to=2026-03-04&limit=3");
    expect(r.body.data.map((o) => o.id)).toEqual([byDate["2026-03-04"]![1], byDate["2026-03-04"]![0], byDate["2026-03-03"]![1]]);
  });

  it("a single business date still works", async () => {
    const r = await list("business_date=2026-03-02");
    expect(r.body.data.map((o) => o.id).sort()).toEqual([...byDate["2026-03-02"]!].sort());
  });

  it("refuses a range that runs backwards, or a date that is not one", async () => {
    const backwards = await list("business_date_from=2026-03-03&business_date_to=2026-03-02");
    expect(backwards.status).toBe(400);
    expect((backwards.body as unknown as { code: string }).code).toBe("validation");
    expect((await list("business_date_from=2026-3-1")).status).toBe(400);
    // A one-day range is not backwards.
    expect((await list("business_date_from=2026-03-02&business_date_to=2026-03-02")).body.data).toHaveLength(2);
  });
});
