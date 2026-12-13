import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import "../src/modules.js";
import { buildApp } from "../src/app.js";
import { api, freshDb, pinBusinessDay, seedMerchant, type SeededMerchant, type TestDb } from "./helpers.js";

/**
 * Closing the day from the POS a few minutes after the 04:00 cutoff closes the night just traded, not the new, empty day
 * (the defect reported in #73). A close with no business_date closes the earliest day not closed that has a shift, an
 * order or a payment on it, else the clock's day; the floor names that day (`day_to_close`) for the POS to show and send.
 */
let db: TestDb;
let call: ReturnType<typeof api>["call"];

beforeAll(async () => {
  db = await freshDb();
  call = api(buildApp()).call;
});
afterAll(async () => {
  vi.useRealTimers();
  await db.drop();
});

type Bar = { m: SeededMerchant; item: string; cash: string };

async function bar(name: string): Promise<Bar> {
  const m = await seedMerchant(db.sql, name);
  const ids = { item: randomUUID(), menu: randomUUID(), cash: randomUUID() };
  const must = async (path: string, body: unknown) => {
    const r = await call("POST", path, { token: m.admin.token, body });
    if (r.status >= 300) throw new Error(`${path} ${r.status} ${JSON.stringify(r.body)}`);
  };
  await must("/v1/products", { id: ids.item, name: "Beer", price: 1200 });
  await must("/v1/menus", { id: ids.menu, brand_id: m.brandId, name: "M", sections: [{ name: "All", items: [{ product_id: ids.item }] }] });
  await must("/v1/channel-links", { channel: "pos", outlet_id: m.outletId, brand_id: m.brandId, menu_id: ids.menu });
  await must("/v1/tender-types", { id: ids.cash, name: "Cash", is_cash: true });
  return { m, item: ids.item, cash: ids.cash };
}

/** The latest 04:00 in Singapore (the seeded merchant's zone and cutoff) at least 20 minutes ago. */
function lastCutoff(): number {
  const real = Date.now();
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Singapore" }).format(new Date(real));
  let cut = Date.parse(`${today}T04:00:00+08:00`);
  if (cut > real - 20 * 60_000) cut -= 86_400_000;
  return cut;
}

const at = (ms: number) => vi.setSystemTime(new Date(ms));

async function openShift(b: Bar) {
  const r = await call<{ data: { id: string; business_date: string } }>("POST", "/v1/shifts", { token: b.m.manager.token, body: { outlet_id: b.m.outletId, station_id: null, float_cents: 10_000 } });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.data;
}

/** An order with one beer, sent; paid in cash (which completes it) unless `open`. */
async function sale(b: Bar, opts: { open?: boolean } = {}) {
  const o = await call<{ data: { id: string; business_date: string } }>("POST", "/v1/orders", { token: b.m.manager.token, body: { order_id: randomUUID(), order_type: "takeaway", takeaway_ref: "T", outlet_id: b.m.outletId, brand_id: b.m.brandId } });
  expect(o.status, JSON.stringify(o.body)).toBe(201);
  const s = await call<{ data: { checks: { id: string; balance: number }[] } }>("POST", `/v1/orders/${o.body.data.id}/lines`, { token: b.m.manager.token, body: { lines: [{ line_id: randomUUID(), product_id: b.item, quantity: 1 }] } });
  await call("POST", `/v1/orders/${o.body.data.id}/fire`, { token: b.m.manager.token, body: {} });
  const total = s.body.data.checks[0]!.balance;
  if (!opts.open) {
    const paid = await call("POST", `/v1/checks/${s.body.data.checks[0]!.id}/payments`, { token: b.m.manager.token, body: { payment_id: randomUUID(), tender_type_id: b.cash, amount: total } });
    expect(paid.status, JSON.stringify(paid.body)).toBe(200);
  }
  return { id: o.body.data.id, business_date: o.body.data.business_date, total };
}

const closeShift = async (b: Bar, id: string, counted: number) => {
  const r = await call("POST", `/v1/shifts/${id}/close`, { token: b.m.manager.token, body: { counted_cash_cents: counted } });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const floor = async (b: Bar) => (await call<{ data: { business_date: string; day_to_close: string } }>("GET", `/v1/outlets/${b.m.outletId}/floor`, { token: b.m.manager.token })).body.data;
const closeDay = (b: Bar, body: Record<string, unknown> = {}) =>
  call<{ data: { business_date: string; report: { sales: { total: number } } }; message?: string; details?: { invariant?: string } }>("POST", `/v1/outlets/${b.m.outletId}/business-days/close`, { token: b.m.manager.token, body });

it("a day closed from the POS just after the cutoff is the night's trading day, not the new empty one", async () => {
  // The pinned-clock test reported with #73 (failed before: the register closed the next, empty day).
  const b = await bar("Night bar");
  pinBusinessDay();
  const cut = lastCutoff();
  at(cut - 60 * 60_000); // 03:00, the bar's last hour
  const shift = await openShift(b);
  const night = shift.business_date;
  const s = await sale(b);

  at(cut + 5 * 60_000); // 04:05: the manager counts the drawer and closes the shift
  await closeShift(b, shift.id, 10_000 + s.total);

  at(cut + 10 * 60_000); // 04:10: then closes the day with no business_date
  const day = await closeDay(b);
  expect(day.status, JSON.stringify(day.body)).toBe(200);
  expect(day.body.data.business_date).toBe(night);
  expect(day.body.data.report.sales.total).toBe(s.total);
});

describe("the day the POS offers to close", () => {
  it("at 04:10 with last night open it is last night; closing it leaves the new day open, and the next sale is dated on it", async () => {
    const b = await bar("Late bar");
    pinBusinessDay();
    const cut = lastCutoff();
    at(cut - 60 * 60_000);
    const shift = await openShift(b);
    const night = shift.business_date;
    const s = await sale(b);
    at(cut + 5 * 60_000);
    await closeShift(b, shift.id, 10_000 + s.total);

    at(cut + 10 * 60_000);
    const before = await floor(b);
    const newDay = before.business_date;
    expect(newDay > night).toBe(true);
    expect(before.day_to_close).toBe(night);
    // The POS sends the day it shows.
    const day = await closeDay(b, { business_date: before.day_to_close });
    expect(day.status, JSON.stringify(day.body)).toBe(200);
    expect(day.body.data.business_date).toBe(night);
    expect(day.body.data.report.sales.total).toBe(s.total);

    const after = await floor(b);
    expect(after.business_date).toBe(newDay);
    expect(after.day_to_close).toBe(newDay);
    const [stored] = await db.sql<{ d: string }[]>`select business_date as d from business_day_closes where outlet_id = ${b.m.outletId}`;
    expect(stored!.d).toBe(night);

    at(cut + 15 * 60_000); // the first sale of the new day
    const next = await openShift(b);
    expect(next.business_date).toBe(newDay);
    const first = await sale(b);
    expect(first.business_date).toBe(newDay);
  });

  it("with only today traded it is today, as before, with or without a date sent", async () => {
    const b = await bar("Day cafe");
    pinBusinessDay();
    const cut = lastCutoff();
    at(cut + 8 * 60 * 60_000); // midday
    const shift = await openShift(b);
    const today = shift.business_date;
    const s = await sale(b);
    await closeShift(b, shift.id, 10_000 + s.total);
    expect((await floor(b)).day_to_close).toBe(today);
    const day = await closeDay(b);
    expect(day.status, JSON.stringify(day.body)).toBe(200);
    expect(day.body.data.business_date).toBe(today);
    expect(day.body.data.report.sales.total).toBe(s.total);

    // An outlet that has not traded at all is offered the clock's day.
    const idle = await bar("Idle cafe");
    expect((await floor(idle)).day_to_close).toBe(today);
  });

  it("is refused while a shift of that day is open, naming the day; a drawer of the new day does not hold it", async () => {
    const b = await bar("Drawer bar");
    pinBusinessDay();
    const cut = lastCutoff();
    at(cut - 60 * 60_000);
    const shift = await openShift(b);
    const night = shift.business_date;
    const s = await sale(b);

    at(cut + 10 * 60_000); // the night's drawer is still open
    expect((await floor(b)).day_to_close).toBe(night);
    const refused = await closeDay(b);
    expect(refused.status).toBe(422);
    expect(refused.body.details?.invariant).toBe("open_shifts");
    expect(refused.body.message).toContain(night);
    // Not the new, empty day instead.
    expect((await db.sql`select 1 from business_day_closes where outlet_id = ${b.m.outletId}`).length).toBe(0);

    await closeShift(b, shift.id, 10_000 + s.total);
    at(cut + 12 * 60_000);
    const morning = await openShift(b); // the new day's drawer opens before anyone closes the night
    expect(morning.business_date > night).toBe(true);
    expect((await floor(b)).day_to_close).toBe(night);
    const day = await closeDay(b, { business_date: night });
    expect(day.status, JSON.stringify(day.body)).toBe(200);
    expect(day.body.data.business_date).toBe(night);
  });

  it("is refused while an order of that day is open, naming the day", async () => {
    const b = await bar("Tab bar");
    pinBusinessDay();
    const cut = lastCutoff();
    at(cut - 60 * 60_000);
    const shift = await openShift(b);
    const night = shift.business_date;
    const tab = await sale(b, { open: true });
    expect(tab.business_date).toBe(night);
    await closeShift(b, shift.id, 10_000);

    at(cut + 10 * 60_000);
    expect((await floor(b)).day_to_close).toBe(night);
    const refused = await closeDay(b);
    expect(refused.status).toBe(422);
    expect(refused.body.details?.invariant).toBe("open_orders");
    expect(refused.body.message).toContain(night);
    expect((await db.sql`select 1 from business_day_closes where outlet_id = ${b.m.outletId}`).length).toBe(0);
  });
});
