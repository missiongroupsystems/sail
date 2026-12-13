import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import "../src/modules.js";
import { buildApp } from "../src/app.js";
import { api, freshDb, pinBusinessDay, seedMerchant, type SeededMerchant, type TestDb } from "./helpers.js";

/**
 * Closing the day from the POS a few minutes after the 04:00 cutoff closes the night just traded, not the new, empty day
 * (the defect reported in #73). A close with no business_date closes the day just before the clock's when it is not
 * closed and was traded (a shift, a payment, a refund, or an order not cancelled with nothing sent), else the clock's
 * day; nothing older. A close with no date whose day was not traded is refused. The floor names the day (`day_to_close`)
 * for the POS to show and send, and the night's close (`prior_day_closed`) while the clock's day has no trading yet.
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

type Bar = { m: SeededMerchant; item: string; cash: string; card: string };

async function bar(name: string): Promise<Bar> {
  const m = await seedMerchant(db.sql, name);
  const ids = { item: randomUUID(), menu: randomUUID(), cash: randomUUID(), card: randomUUID() };
  const must = async (path: string, body: unknown) => {
    const r = await call("POST", path, { token: m.admin.token, body });
    if (r.status >= 300) throw new Error(`${path} ${r.status} ${JSON.stringify(r.body)}`);
  };
  await must("/v1/products", { id: ids.item, name: "Beer", price: 1200 });
  await must("/v1/menus", { id: ids.menu, brand_id: m.brandId, name: "M", sections: [{ name: "All", items: [{ product_id: ids.item }] }] });
  await must("/v1/channel-links", { channel: "pos", outlet_id: m.outletId, brand_id: m.brandId, menu_id: ids.menu });
  await must("/v1/tender-types", { id: ids.cash, name: "Cash", is_cash: true });
  await must("/v1/tender-types", { id: ids.card, name: "Card", is_cash: false });
  return { m, item: ids.item, cash: ids.cash, card: ids.card };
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
const DAY = 86_400_000;

async function openShift(b: Bar) {
  const r = await call<{ data: { id: string; business_date: string } }>("POST", "/v1/shifts", { token: b.m.manager.token, body: { outlet_id: b.m.outletId, station_id: null, float_cents: 10_000 } });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.data;
}

/** An order with one beer, sent; paid (which completes it) unless `open`, in cash unless `card`. */
async function sale(b: Bar, opts: { open?: boolean; card?: boolean } = {}) {
  const o = await call<{ data: { id: string; business_date: string } }>("POST", "/v1/orders", { token: b.m.manager.token, body: { order_id: randomUUID(), order_type: "takeaway", takeaway_ref: "T", outlet_id: b.m.outletId, brand_id: b.m.brandId } });
  expect(o.status, JSON.stringify(o.body)).toBe(201);
  const s = await call<{ data: { checks: { id: string; balance: number }[] } }>("POST", `/v1/orders/${o.body.data.id}/lines`, { token: b.m.manager.token, body: { lines: [{ line_id: randomUUID(), product_id: b.item, quantity: 1 }] } });
  await call("POST", `/v1/orders/${o.body.data.id}/fire`, { token: b.m.manager.token, body: {} });
  const check = s.body.data.checks[0]!;
  if (!opts.open) await pay(b, check.id, check.balance, opts.card);
  return { id: o.body.data.id, business_date: o.body.data.business_date, total: check.balance, check: check.id };
}

async function pay(b: Bar, check: string, amount: number, card = false) {
  const paid = await call<{ data: { business_date: string } }>("POST", `/v1/checks/${check}/payments`, { token: b.m.manager.token, body: { payment_id: randomUUID(), tender_type_id: card ? b.card : b.cash, amount } });
  expect(paid.status, JSON.stringify(paid.body)).toBe(200);
}

const closeShift = async (b: Bar, id: string, counted: number) => {
  const r = await call("POST", `/v1/shifts/${id}/close`, { token: b.m.manager.token, body: { counted_cash_cents: counted } });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
type Floor = { business_date: string; day_to_close: string; day_closed: { business_date: string } | null; prior_day_closed: { business_date: string; closed_at: string } | null };
const floor = async (b: Bar) => {
  const r = await call<{ data: Floor }>("GET", `/v1/outlets/${b.m.outletId}/floor`, { token: b.m.manager.token });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.data;
};
const closes = async (b: Bar) => (await db.sql<{ d: string }[]>`select business_date as d from business_day_closes where outlet_id = ${b.m.outletId} order by business_date`).map((r) => r.d);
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

    // The new day has no trading yet: the floor names the night's close, so the POS goes on showing it closed.
    const after = await floor(b);
    expect(after.business_date).toBe(newDay);
    expect(after.day_to_close).toBe(newDay);
    expect(after.prior_day_closed?.business_date).toBe(night);
    expect(after.day_closed).toBeNull();
    expect(await closes(b)).toEqual([night]);

    at(cut + 15 * 60_000); // the first sale of the new day
    const next = await openShift(b);
    expect(next.business_date).toBe(newDay);
    // A drawer is trading: the new day is offered as before.
    expect((await floor(b)).prior_day_closed).toBeNull();
    const first = await sale(b);
    expect(first.business_date).toBe(newDay);
    expect(await floor(b)).toMatchObject({ day_to_close: newDay, prior_day_closed: null });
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
    expect(await closes(b)).toEqual([]);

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
    expect(await closes(b)).toEqual([]);
  });

  it("a traded day two days back is never offered: with yesterday untraded, then traded and closed, it is the clock's day", async () => {
    // Fails under "the earliest unclosed traded day, however old": day_to_close would stay on the old day for good.
    const b = await bar("Old bar");
    pinBusinessDay();
    const cut = lastCutoff();
    at(cut - DAY - 60 * 60_000); // two days back, 03:00
    const shift = await openShift(b);
    const old = shift.business_date;
    const s = await sale(b);
    await closeShift(b, shift.id, 10_000 + s.total);

    at(cut + 10 * 60_000); // yesterday not traded
    const f = await floor(b);
    expect(old < f.business_date).toBe(true);
    expect(f).toMatchObject({ day_to_close: f.business_date, prior_day_closed: null });
    // Today has no trading either: a close with no date closes nothing, and never the old day.
    const refused = await closeDay(b);
    expect(refused.status, JSON.stringify(refused.body)).toBe(422);
    expect(refused.body.details?.invariant).toBe("no_trading");
    expect(await closes(b)).toEqual([]);

    at(cut - 60 * 60_000); // yesterday traded, then closed with its date
    const y = await openShift(b);
    const yesterday = y.business_date;
    expect(old < yesterday && yesterday < f.business_date).toBe(true);
    const ys = await sale(b);
    await closeShift(b, y.id, 10_000 + ys.total);
    expect((await closeDay(b, { business_date: yesterday })).status).toBe(200);

    at(cut + 20 * 60_000);
    expect(await floor(b)).toMatchObject({ day_to_close: f.business_date, prior_day_closed: { business_date: yesterday } });
    expect(await closes(b)).toEqual([yesterday]);
  });

  it("an order left open weeks back changes neither the day to close nor today's close", async () => {
    // Fails under the unlimited rule: the old tab's day is the earliest open traded day, so it is offered and refused.
    const b = await bar("Tab left open");
    pinBusinessDay();
    const cut = lastCutoff();
    at(cut - 20 * DAY - 60 * 60_000);
    const tab = await sale(b, { open: true });

    at(cut + 8 * 60 * 60_000); // midday today
    const shift = await openShift(b);
    const today = shift.business_date;
    expect(tab.business_date < today).toBe(true);
    const s = await sale(b);
    await closeShift(b, shift.id, 10_000 + s.total);
    expect((await floor(b)).day_to_close).toBe(today);
    const day = await closeDay(b);
    expect(day.status, JSON.stringify(day.body)).toBe(200);
    expect(day.body.data.business_date).toBe(today);
    expect(await closes(b)).toEqual([today]);
  });

  it("a yesterday whose only orders were cancelled with nothing sent is not offered", async () => {
    // Fails if any order counts as trading: yesterday would be offered (and a close with no date would close it).
    const b = await bar("Mistake bar");
    pinBusinessDay();
    const cut = lastCutoff();
    at(cut - 60 * 60_000);
    for (const withLine of [false, true]) {
      const o = await call<{ data: { id: string } }>("POST", "/v1/orders", { token: b.m.manager.token, body: { order_id: randomUUID(), order_type: "takeaway", takeaway_ref: "X", outlet_id: b.m.outletId, brand_id: b.m.brandId } });
      expect(o.status).toBe(201);
      if (withLine) await call("POST", `/v1/orders/${o.body.data.id}/lines`, { token: b.m.manager.token, body: { lines: [{ line_id: randomUUID(), product_id: b.item, quantity: 1 }] } });
      const cancelled = await call("POST", `/v1/orders/${o.body.data.id}/cancel`, { token: b.m.manager.token, body: { reason: "Opened by mistake" } });
      expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    }

    at(cut + 10 * 60_000);
    const f = await floor(b);
    expect(f).toMatchObject({ day_to_close: f.business_date, prior_day_closed: null });
    expect((await closeDay(b)).body.details?.invariant).toBe("no_trading");
    expect(await closes(b)).toEqual([]);
  });

  it("a yesterday with only a refund on it is offered, and closed with no date", async () => {
    // Fails if refunds do not count as trading: yesterday holds nothing else, so the clock's day would be offered.
    const b = await bar("Refund bar");
    pinBusinessDay();
    const cut = lastCutoff();
    at(cut - DAY - 60 * 60_000); // sold two days back, by card (no drawer)
    const s = await sale(b, { card: true });

    at(cut - 60 * 60_000); // refunded yesterday
    const refund = await call<{ data: unknown }>("POST", `/v1/checks/${s.check}/refunds`, { token: b.m.manager.token, body: { refund_id: randomUUID(), request: { kind: "full" }, reason: "Guest complaint", print: false } });
    expect(refund.status, JSON.stringify(refund.body)).toBe(201);
    const [r] = await db.sql<{ d: string }[]>`select business_date as d from refunds where outlet_id = ${b.m.outletId}`;
    const yesterday = r!.d;
    expect(yesterday > s.business_date).toBe(true);
    // Nothing else is dated yesterday.
    const [other] = await db.sql<{ n: number }[]>`select (select count(*) from orders where outlet_id = ${b.m.outletId} and business_date = ${yesterday})
      + (select count(*) from payments where outlet_id = ${b.m.outletId} and business_date = ${yesterday})
      + (select count(*) from shifts where outlet_id = ${b.m.outletId} and business_date = ${yesterday}) as n`;
    expect(Number(other!.n)).toBe(0);

    at(cut + 10 * 60_000);
    expect((await floor(b)).day_to_close).toBe(yesterday);
    const day = await closeDay(b);
    expect(day.status, JSON.stringify(day.body)).toBe(200);
    expect(day.body.data.business_date).toBe(yesterday);
  });

  it("a yesterday with only a payment on it is offered, and closed with no date", async () => {
    // Fails if payments do not count as trading: the order is dated two days back, so yesterday would hold nothing.
    const b = await bar("Late payer");
    pinBusinessDay();
    const cut = lastCutoff();
    at(cut - DAY - 60 * 60_000);
    const tab = await sale(b, { open: true });

    at(cut - 60 * 60_000); // paid yesterday, by card
    await pay(b, tab.check, tab.total, true);
    const [p] = await db.sql<{ d: string }[]>`select business_date as d from payments where outlet_id = ${b.m.outletId}`;
    const yesterday = p!.d;
    expect(yesterday > tab.business_date).toBe(true);
    const [other] = await db.sql<{ n: number }[]>`select (select count(*) from orders where outlet_id = ${b.m.outletId} and business_date = ${yesterday})
      + (select count(*) from refunds where outlet_id = ${b.m.outletId} and business_date = ${yesterday})
      + (select count(*) from shifts where outlet_id = ${b.m.outletId} and business_date = ${yesterday}) as n`;
    expect(Number(other!.n)).toBe(0);

    at(cut + 10 * 60_000);
    expect((await floor(b)).day_to_close).toBe(yesterday);
    const day = await closeDay(b);
    expect(day.status, JSON.stringify(day.body)).toBe(200);
    expect(day.body.data.business_date).toBe(yesterday);
  });

  it("a shift alone, opened and closed with no sale, is trading", async () => {
    // Fails if shifts do not count (the only activity yesterday is the drawer).
    const b = await bar("Quiet bar");
    pinBusinessDay();
    const cut = lastCutoff();
    at(cut - 60 * 60_000);
    const shift = await openShift(b);
    await closeShift(b, shift.id, 10_000);
    at(cut + 10 * 60_000);
    expect((await floor(b)).day_to_close).toBe(shift.business_date);
  });
});

describe("a close with no date never closes a day with no trading", () => {
  it("after the night is closed, a second close with no date is refused and stores nothing; with the empty day's date it closes as before", async () => {
    // Fails without the refusal: the retry closes the new, empty day early (the original defect, one call later).
    const b = await bar("Retry bar");
    pinBusinessDay();
    const cut = lastCutoff();
    at(cut - 60 * 60_000);
    const shift = await openShift(b);
    const night = shift.business_date;
    const s = await sale(b);
    at(cut + 5 * 60_000);
    await closeShift(b, shift.id, 10_000 + s.total);

    at(cut + 10 * 60_000);
    const first = await closeDay(b);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.data.business_date).toBe(night);
    const newDay = (await floor(b)).business_date;

    const again = await closeDay(b);
    expect(again.status, JSON.stringify(again.body)).toBe(422);
    expect(again.body.details?.invariant).toBe("no_trading");
    expect(again.body.message).toContain(newDay);
    expect((again.body as { remedy?: string }).remedy).toContain("business_date");
    expect(await closes(b)).toEqual([night]);
    expect(await floor(b)).toMatchObject({ business_date: newDay, day_to_close: newDay, day_closed: null, prior_day_closed: { business_date: night } });

    // Closing the empty day on purpose, by its date, follows the rules it always had.
    const onPurpose = await closeDay(b, { business_date: newDay });
    expect(onPurpose.status, JSON.stringify(onPurpose.body)).toBe(200);
    expect(onPurpose.body.data.business_date).toBe(newDay);
    expect(await closes(b)).toEqual([night, newDay]);
    expect(await floor(b)).toMatchObject({ day_to_close: newDay, day_closed: { business_date: newDay }, prior_day_closed: null });
  });

  it("with the clock's day closed early the day to close stays on it, never a future day", async () => {
    // Fails if the resolver started from the current business date (the next day once the clock's closed early).
    const b = await bar("Early bar");
    pinBusinessDay();
    const cut = lastCutoff();
    at(cut + 8 * 60 * 60_000);
    const shift = await openShift(b);
    const today = shift.business_date;
    const s = await sale(b);
    await closeShift(b, shift.id, 10_000 + s.total);
    expect((await closeDay(b)).status).toBe(200);

    at(cut + 9 * 60 * 60_000); // a sale after the early close is dated on the next day
    const next = await openShift(b);
    expect(next.business_date > today).toBe(true);
    await sale(b);
    expect(await floor(b)).toMatchObject({ business_date: next.business_date, day_to_close: today, day_closed: { business_date: today }, prior_day_closed: null });
    const again = await closeDay(b);
    expect(again.status).toBe(409);
    expect(again.body.message).toContain(`${today} is already closed`);
    expect(await closes(b)).toEqual([today]);
  });

  it("an agent's close with no date follows the same day: a traded night is pinned, an untraded day is refused", async () => {
    // Fails if statePin picked its own day (the clock's) or skipped the refusal.
    const b = await bar("Agent bar");
    const id = await call<{ data: { credential: string } }>("POST", "/v1/agent-identities", { token: b.m.admin.token, body: { name: "closer", role: "manager", toolsets: ["pos.payment", "pos.read"], risk_ceiling: "T2" } });
    expect(id.status, JSON.stringify(id.body)).toBe(201);
    const session = await call<{ data: { agent_token: string } }>("POST", "/v1/agent-sessions", { body: { credential: id.body.data.credential }, idempotencyKey: null });
    const agent = session.body.data.agent_token;
    const propose = () => call<{ data: { status: string; pin?: { business_date: string } | null }; details?: { invariant?: string } }>("POST", `/v1/outlets/${b.m.outletId}/business-days/close`, { token: agent, body: {} });
    pinBusinessDay();
    const cut = lastCutoff();

    at(cut + 10 * 60_000); // nothing traded yet
    const refused = await propose();
    expect(refused.status, JSON.stringify(refused.body)).toBe(422);
    expect(refused.body.details?.invariant).toBe("no_trading");

    at(cut - 60 * 60_000);
    const shift = await openShift(b);
    const s = await sale(b);
    await closeShift(b, shift.id, 10_000 + s.total);
    at(cut + 10 * 60_000);
    const proposed = await propose();
    expect(proposed.status, JSON.stringify(proposed.body)).toBe(202);
    const [row] = await db.sql<{ pin: { business_date: string } }[]>`select pin from proposals where merchant_id = ${b.m.merchantId} order by created_at desc limit 1`;
    expect(row!.pin.business_date).toBe(shift.business_date);
  });
});
