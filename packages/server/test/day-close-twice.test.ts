import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "../src/modules.js";
import { buildApp } from "../src/app.js";
import { api, freshDb, seedMerchant, type SeededMerchant, type TestDb } from "./helpers.js";

// A business day closes once. A second close, even one sent at the same moment as the first (two managers, or a
// double tap), is refused in words rather than with a database error, and the Z-report then says the day is closed.
let db: TestDb;
let A: SeededMerchant;
let call: ReturnType<typeof api>["call"];

beforeAll(async () => {
  db = await freshDb();
  call = api(buildApp()).call;
  A = await seedMerchant(db.sql, "Alpha");
});
afterAll(async () => db?.drop());

describe("closing a business day that is already closed", () => {
  it("two closes at once: one closes the day, the other is told it is already closed", async () => {
    const day = "2026-03-02";
    const close = () => call<{ code?: string; message?: string; data?: { business_date: string } }>("POST", `/v1/outlets/${A.outletId}/business-days/close`, { token: A.admin.token, body: { business_date: day } });
    const answers = await Promise.all([close(), close()]);
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
    const refused = answers.find((a) => a.status === 409)!;
    expect(refused.body.code).toBe("state_conflict");
    expect(refused.body.message).toBe(`Business day ${day} is already closed`);
    const again = await close();
    expect(again.status).toBe(409);
    expect(again.body.message).toBe(`Business day ${day} is already closed`);
    expect((await db.sql`select count(*)::int as n from business_day_closes where outlet_id = ${A.outletId} and business_date = ${day}`)[0]!.n).toBe(1);
    // What the back office reads to stop offering the close.
    const z = await call<{ data: { closed: { closed_at: string; closed_by: string | null } | null } }>("GET", `/v1/outlets/${A.outletId}/z-report?business_date=${day}`, { token: A.admin.token });
    expect(z.status).toBe(200);
    expect(z.body.data.closed?.closed_at).toEqual(expect.any(String));
    const open = await call<{ data: { closed: unknown } }>("GET", `/v1/outlets/${A.outletId}/z-report?business_date=2026-03-03`, { token: A.admin.token });
    expect(open.body.data.closed).toBeNull();
  });
});

describe("the floor says when the clock's business day was closed early (review U6)", () => {
  it("after an early close, new orders go to the next day and the floor names the closed day, which the POS reads instead of its own memory", async () => {
    type Floor = { data: { business_date: string; day_closed: { business_date: string; closed_at: string } | null } };
    const before = await call<Floor>("GET", `/v1/outlets/${A.outletId}/floor`, { token: A.admin.token });
    expect(before.body.data.day_closed).toBeNull();
    const today = before.body.data.business_date;
    // Nothing was traded today: a close with no date would be refused (no_trading), so the empty day is closed by its date.
    const closed = await call<{ data: { closed_at: string } }>("POST", `/v1/outlets/${A.outletId}/business-days/close`, { token: A.admin.token, body: { business_date: today } });
    expect(closed.status, JSON.stringify(closed.body)).toBe(200);
    const after = await call<Floor>("GET", `/v1/outlets/${A.outletId}/floor`, { token: A.admin.token });
    expect(after.body.data.business_date > today).toBe(true);
    expect(after.body.data.day_closed).toEqual({ business_date: today, closed_at: expect.any(String) });
    // The next day is not offered: the register refuses it until it starts.
    const again = await call<{ message?: string }>("POST", `/v1/outlets/${A.outletId}/business-days/close`, { token: A.admin.token, body: {} });
    expect(again.status).toBe(409);
  });
});
