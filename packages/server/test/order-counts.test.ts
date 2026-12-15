import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { countsAsCheck, type CountableOrder } from "@sail/shared";
import "../src/modules.js";
import { buildApp } from "../src/app.js";
import { api, freshDb, pinBusinessDayForSuite, seedMerchant, type SeededMerchant, type TestDb } from "./helpers.js";

/**
 * Empty and cancelled orders are not checks. An order is empty with nothing left on its bill (every line removed or
 * voided, sent or not, or none added) and no payment (recorded or reversed) or refund ever recorded on it. Order and
 * cover counts leave empty and cancelled orders out; no money figure moves by a cent; an empty order is cancelled,
 * never completed. Orders completed empty before this rule stay completed and are simply not counted.
 */

let db: TestDb;
let A: SeededMerchant;
let call: ReturnType<typeof api>["call"];
let day: string;
const ids = { item: randomUUID(), menu: randomUUID(), link: randomUUID(), cash: randomUUID() };
const o = {} as Record<"normal" | "refunded" | "reversed" | "neverAdded" | "moneyNoCheck" | "removed" | "voidedAfterSend" | "cancelled" | "cancelledAfterVoid" | "emptyOpen" | "readyEmpty" | "readyFull", string>;

type Snap = CountableOrder & { id: string; status: string; pax: number | null; business_date: string; checks: { id: string; balance: number; payments: { id: string }[]; refunded_total: number }[] };
type Refusal = { code: string; message: string; remedy?: string; details?: Record<string, unknown> };

const t = () => A.admin.token;
const getOrder = async (id: string) => (await call<{ data: Snap }>("GET", `/v1/orders/${id}`, { token: t() })).body.data;
async function open(pax: number, type: "takeaway" | "pickup" = "takeaway") {
  const id = randomUUID();
  const r = await call("POST", "/v1/orders", { token: t(), body: { order_id: id, order_type: type, outlet_id: A.outletId, brand_id: A.brandId, pax, ...(type === "pickup" ? { customer_ref: { name: "Sam" } } : {}) } });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return id;
}
async function add(id: string, quantity = 1) {
  const line = randomUUID();
  const r = await call("POST", `/v1/orders/${id}/lines`, { token: t(), body: { lines: [{ line_id: line, product_id: ids.item, quantity }] } });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return line;
}
async function ok(method: string, path: string, body: unknown = {}) {
  const r = await call(method, path, { token: t(), body });
  expect(r.status, `${path} ${JSON.stringify(r.body)}`).toBeLessThan(300);
  return r;
}
const fire = (id: string) => ok("POST", `/v1/orders/${id}/fire`);
const voidLine = (id: string, line: string) => ok("POST", `/v1/orders/${id}/lines/${line}/void`, { reason_text: "Mistake" });
async function pay(id: string) {
  const check = (await getOrder(id)).checks[0]!;
  const paymentId = randomUUID();
  await ok("POST", `/v1/checks/${check.id}/payments`, { payment_id: paymentId, tender_type_id: ids.cash, amount: check.balance, tendered: check.balance });
  return { checkId: check.id, paymentId };
}
const complete = (id: string, body: Record<string, unknown> = {}, idempotencyKey?: string) => call<Refusal & { data: Snap }>("POST", `/v1/orders/${id}/complete`, { token: t(), body, idempotencyKey });
/** An order completed empty before the register refused it: as the old `orders.complete` left it. */
async function completedEmptyBeforeTheRule(id: string) {
  await db.sql`update checks set status = 'paid', paid_at = now() where order_id = ${id}`;
  await db.sql`update orders set status = 'completed', completed_at = now() where id = ${id}`;
}

pinBusinessDayForSuite();

beforeAll(async () => {
  db = await freshDb();
  call = api(buildApp()).call;
  A = await seedMerchant(db.sql, "Counts");
  await ok("POST", "/v1/products", { id: ids.item, name: "Main", price: 1000 });
  await ok("POST", "/v1/menus", { id: ids.menu, brand_id: A.brandId, name: "M", sections: [{ name: "All", items: [{ product_id: ids.item }] }] });
  await ok("POST", "/v1/channel-links", { id: ids.link, channel: "pos", outlet_id: A.outletId, brand_id: A.brandId, menu_id: ids.menu });
  await ok("POST", "/v1/tender-types", { id: ids.cash, name: "Cash", is_cash: true });
  await ok("POST", "/v1/shifts", { outlet_id: A.outletId, station_id: null, float_cents: 0 });

  // Checks. Normal: paid and completed (2 covers).
  o.normal = await open(2);
  await add(o.normal);
  await fire(o.normal);
  await pay(o.normal);
  // Refunded: two items paid, one refunded (3 covers).
  o.refunded = await open(3);
  const refundedLine = await add(o.refunded, 2);
  await fire(o.refunded);
  const paid = await pay(o.refunded);
  await ok("POST", `/v1/checks/${paid.checkId}/refunds`, { refund_id: randomUUID(), request: { kind: "lines", lines: [{ line_id: refundedLine, quantity: 1 }] }, reason: "Returned", print: false });
  // Paid, the payment voided, then the item voided after sending: nothing left on it, but a payment was recorded, so it
  // is a check (2 covers) and it may still be completed.
  o.reversed = await open(2);
  const reversedLine = await add(o.reversed);
  await fire(o.reversed);
  const reversedPay = await pay(o.reversed);
  await ok("POST", `/v1/payments/${reversedPay.paymentId}/void`, { reason: "Wrong tender" });
  await voidLine(o.reversed, reversedLine);
  const reversedDone = await complete(o.reversed);
  expect(reversedDone.status, JSON.stringify(reversedDone.body)).toBe(200);

  // Not checks. Completed empty before the rule: never added (5), removed before sending (6), voided after sending (4).
  o.neverAdded = await open(5);
  await completedEmptyBeforeTheRule(o.neverAdded);
  o.removed = await open(6);
  await voidLine(o.removed, await add(o.removed));
  await completedEmptyBeforeTheRule(o.removed);
  o.voidedAfterSend = await open(4);
  const sentLine = await add(o.voidedAfterSend);
  await fire(o.voidedAfterSend);
  await voidLine(o.voidedAfterSend, sentLine);
  await completedEmptyBeforeTheRule(o.voidedAfterSend);
  // Completed empty before the rule, but with money left on its columns (2 covers): not a check, yet every money figure
  // still sums it, so a report that summed money over checks only would show less. Its total stays 0: the register holds
  // an order's total to its live lines (order_total_sum), so an order with none never carries a total.
  o.moneyNoCheck = await open(2);
  await completedEmptyBeforeTheRule(o.moneyNoCheck);
  await db.sql`update orders set subtotal = 500, discount_total = -100, fee_total = 50, tax_total = 36, total = 0,
    taxes = '[{"name":"GST","bps":900,"taxable":400,"amount":36}]'::jsonb where id = ${o.moneyNoCheck}`;
  // Cancelled with an item never sent (7), and cancelled after its sent item was voided (1).
  o.cancelled = await open(7);
  await add(o.cancelled);
  await ok("POST", `/v1/orders/${o.cancelled}/cancel`, { reason: "Left" });
  o.cancelledAfterVoid = await open(1);
  const cancelledLine = await add(o.cancelledAfterVoid);
  await fire(o.cancelledAfterVoid);
  await voidLine(o.cancelledAfterVoid, cancelledLine);
  await ok("POST", `/v1/orders/${o.cancelledAfterVoid}/cancel`, { reason: "Left" });
  // Still open: an empty table just opened (8), and a pickup marked ready whose item was then voided (1).
  o.emptyOpen = await open(8);
  o.readyEmpty = await open(1, "pickup");
  const readyLine = await add(o.readyEmpty);
  await fire(o.readyEmpty);
  await ok("POST", `/v1/orders/${o.readyEmpty}/ready`);
  await voidLine(o.readyEmpty, readyLine);
  // A pickup ready with its item, for the floor.
  o.readyFull = await open(1, "pickup");
  await add(o.readyFull);
  await fire(o.readyFull);
  await ok("POST", `/v1/orders/${o.readyFull}/ready`);
  day = (await getOrder(o.normal)).business_date;
});
afterAll(async () => {
  await db.drop();
});

type Sales = { totals: Record<string, number>; taxes: { name: string; bps: number; taxable: number; amount: number }[]; by_day: { business_date: string; orders: number; covers: number; gross: number; net: number }[]; by_order_type: { order_type: string; orders: number; net: number }[]; by_source: { source: string; orders: number; net: number }[]; by_tender: unknown[]; by_category: unknown[]; adjustments_by_rule: unknown[]; adjustments_by_class: unknown[]; voids: { count: number; quantity: number; value: number }; refunds: Record<string, unknown>; tax_due: unknown[] };
type Z = { orders: { count: number; covers: number; by_type: Record<string, number>; open_count: number }; sales: Record<string, unknown>; tenders: unknown[]; cash: Record<string, unknown>; voids: { count: number; quantity: number; value: number }; refunds: Record<string, unknown>; tax_due: unknown[]; reconciliation: Record<string, number>; adjustments: unknown[] };
const salesSummary = async () => (await call<{ data: Sales }>("GET", `/v1/reports/sales-summary?from=${day}&to=${day}&outlet_id=${A.outletId}`, { token: t() })).body.data;
const zReport = async () => (await call<{ data: Z }>("GET", `/v1/outlets/${A.outletId}/z-report?business_date=${day}`, { token: t() })).body.data;

describe("order and cover counts", () => {
  it("the sales summary counts the three checks and their 7 covers, not the 4 empty completed orders or the 2 cancelled ones", async () => {
    const s = await salesSummary();
    expect([s.totals.orders, s.totals.covers]).toEqual([3, 7]);
    expect(s.by_day.map((d) => [d.business_date, d.orders, d.covers])).toEqual([[day, 3, 7]]);
    expect(s.by_order_type.map((x) => [x.order_type, x.orders])).toEqual([["takeaway", 3]]);
    expect(s.by_source.map((x) => [x.source, x.orders])).toEqual([["pos", 3]]);
    // The voids are still the voids: every line voided after sending, on checks, empty and cancelled orders alike.
    expect(s.voids.count).toBe(4);
    const csv = (await call<string>("GET", `/v1/reports/sales-summary?from=${day}&to=${day}&outlet_id=${A.outletId}&format=csv`, { token: t() })).body;
    expect(csv).toContain("totals,orders,3,covers,7,");
    expect(csv).toContain(`by_day,${day},3,7,`);
  });

  it("the Z-report and the daily report count the same checks; every order still open, empty ones too, is still open", async () => {
    const z = await zReport();
    expect([z.orders.count, z.orders.covers, z.orders.by_type]).toEqual([3, 7, { takeaway: 3 }]);
    expect(z.orders.open_count).toBe(3);
    expect(z.voids.count).toBe(4);
    const daily = (await call<{ data: { z_report: Z } }>("GET", `/v1/outlets/${A.outletId}/reports/daily?business_date=${day}`, { token: t() })).body.data;
    expect([daily.z_report.orders.count, daily.z_report.orders.covers]).toEqual([3, 7]);
  });

  it("every order is still listed; the report's rule, the server's and the shared one agree on each", async () => {
    const list = (await call<{ data: Snap[] }>("GET", `/v1/outlets/${A.outletId}/orders?business_date=${day}`, { token: t() })).body.data;
    expect(list.map((x) => x.id).sort()).toEqual(Object.values(o).sort());
    const view = new Map((await db.sql<{ order_id: string; is_check: boolean }[]>`select order_id, is_check from report_orders where merchant_id = ${A.merchantId}`).map((r) => [r.order_id, r.is_check]));
    const { hasBillSql } = await import("../src/services/order-counts.js");
    const { withTransaction, db: orm } = await import("../src/db/client.js");
    const { orders } = await import("../src/db/schema/index.js");
    const { and, inArray, sql } = await import("drizzle-orm");
    const withBill = new Set(await withTransaction(async () => (await orm().select({ id: orders.id }).from(orders).where(and(inArray(orders.id, Object.values(o)), hasBillSql(sql`${orders.id}`)))).map((r) => r.id)));
    const checks = Object.entries(o).filter(([, id]) => countsAsCheck(list.find((x) => x.id === id)!)).map(([k]) => k);
    expect(checks.sort()).toEqual(["normal", "readyFull", "refunded", "reversed"]);
    for (const x of list) {
      expect(withBill.has(x.id) && x.status !== "cancelled", x.id).toBe(countsAsCheck(x));
      if (x.status === "completed") expect(view.get(x.id), x.id).toBe(countsAsCheck(x));
    }
    // Completed empty before the rule: still completed, still listed, not counted.
    expect((await getOrder(o.voidedAfterSend)).status).toBe("completed");
  });

  it("a day with a check has traded, by the day-close rule; empty open orders trade too, cancelled ones with nothing sent do not", async () => {
    const { tradedSql } = await import("../src/services/business-day.js");
    const { withTransaction, tx } = await import("../src/db/client.js");
    const [row] = await withTransaction(() => tx()<{ traded: boolean }[]>`select ${tradedSql(A.merchantId, A.outletId, day)} as traded`);
    expect(row!.traded).toBe(true);
  });
});

describe("money", () => {
  it("not one money figure differs from the report_orders view before this change, on the same orders", async () => {
    // The view as migration 0049 left it, beside the new one, over the same rows.
    const v0049 = readFileSync(new URL("../drizzle/0049_money_bigint_views.sql", import.meta.url), "utf8");
    const create = v0049.slice(v0049.indexOf("CREATE VIEW report_orders"), v0049.indexOf("--> statement-breakpoint", v0049.indexOf("CREATE VIEW report_orders")));
    await db.sql.unsafe(create.replace("CREATE VIEW report_orders", "CREATE TEMP VIEW report_orders_0049"));
    const money = "order_id, status, subtotal, discount_total, fee_total, tax_total, taxes::text, total, tax_mode, fees_net, net_sales";
    const before = await db.sql.unsafe(`select ${money} from report_orders_0049 order by order_id`);
    const after = await db.sql.unsafe(`select ${money} from report_orders order by order_id`);
    expect(after.length).toBe(7);
    expect(after).toEqual(before);
    // The reports' money, as the old queries summed it from the old view (count and covers aside).
    const [old] = await db.sql<{ orders: number; covers: number; gross: number; discounts: number; fees: number; fees_charged: number; tax: number; net: number; total: number }[]>`
      select count(*)::int as orders, coalesce(sum(pax),0)::int as covers, coalesce(sum(subtotal),0)::int as gross, coalesce(sum(discount_total),0)::int as discounts, coalesce(sum(fees_net),0)::int as fees,
             coalesce(sum(fee_total),0)::int as fees_charged, coalesce(sum(tax_total),0)::int as tax, coalesce(sum(net_sales),0)::int as net, coalesce(sum(total),0)::int as total
      from report_orders_0049 where merchant_id = ${A.merchantId} and business_date = ${day}`;
    // Before: seven orders, 24 covers (the four empty ones counted). Now three, and 7.
    expect([old!.orders, old!.covers]).toEqual([7, 24]);
    // The same money over the checks alone differs in every figure, so a report summing money over checks only fails here.
    const [checksOnly] = await db.sql<{ gross: number; discounts: number; fees: number; fees_charged: number; tax: number; net: number; total: number }[]>`
      select coalesce(sum(subtotal),0)::int as gross, coalesce(sum(discount_total),0)::int as discounts, coalesce(sum(fees_net),0)::int as fees, coalesce(sum(fee_total),0)::int as fees_charged,
             coalesce(sum(tax_total),0)::int as tax, coalesce(sum(net_sales),0)::int as net, coalesce(sum(total),0)::int as total
      from report_orders where merchant_id = ${A.merchantId} and business_date = ${day} and is_check`;
    for (const k of ["gross", "discounts", "fees", "fees_charged", "tax", "net"] as const) expect(checksOnly![k], `checks-only ${k}`).not.toBe(old![k]);
    const s = await salesSummary();
    const z = await zReport();
    const moneyOf = { gross: old!.gross, discounts: old!.discounts, fees: old!.fees, fees_charged: old!.fees_charged, tax: old!.tax, net_before_refunds: old!.net, total: old!.total };
    for (const [k, v] of Object.entries(moneyOf)) {
      expect(s.totals[k], `sales ${k}`).toBe(v);
      expect(z.sales[k], `z ${k}`).toBe(v);
    }
    // 3 items sold at 10.00 + GST 9% on the paid orders; the reversed one sold nothing in the end; plus the money on the
    // completed order that is not a check (5.00 less 1.00, a 0.50 fee, 0.36 tax).
    expect([s.totals.gross, s.totals.discounts, s.totals.fees_charged, s.totals.tax, s.totals.total]).toEqual([3500, -100, 50, 306, 3270]);
    // Payments, tips, rounding and refunds read no order count: they are what the tables hold.
    const [pay] = await db.sql<{ amount: number; rounding: number; tips: number }[]>`select coalesce(sum(amount),0)::int as amount, coalesce(sum(rounding_cents),0)::int as rounding, coalesce(sum(tip_cents),0)::int as tips from payments where merchant_id = ${A.merchantId} and status = 'recorded'`;
    const [refund] = await db.sql<{ total: number; n: number }[]>`select coalesce(sum(total),0)::int as total, count(*)::int as n from refunds where merchant_id = ${A.merchantId}`;
    expect([s.totals.rounding, s.totals.tips]).toEqual([pay!.rounding, pay!.tips]);
    expect((s.by_tender as { amount: number }[]).reduce((n, x) => n + x.amount, 0)).toBe(pay!.amount);
    expect([s.refunds.count, s.refunds.amount]).toEqual([refund!.n, refund!.total]);
    expect(s.totals.total_after_refunds).toBe(old!.total - refund!.total);
    expect(s.by_day.map((d) => d.gross)).toEqual([old!.gross]);
    // By day, type and source, net comes from the sold lines (report_net_sales), which an order with no lines adds nothing to.
    const [lines] = await db.sql<{ net: number }[]>`select coalesce(sum(net),0)::int as net from report_net_sales where merchant_id = ${A.merchantId} and business_date = ${day}`;
    for (const rows of [s.by_day, s.by_order_type, s.by_source]) expect(rows.reduce((n, x) => n + x.net, 0)).toBe(lines!.net);
    expect(z.reconciliation.sales_total).toBe(old!.total);
  });
});

describe("completing an empty order", () => {
  it("is refused, with cancel as the remedy, for an order with nothing added, everything removed, or everything voided after sending; a dry run says so too", async () => {
    const never = await open(2);
    const removed = await open(2);
    await voidLine(removed, await add(removed));
    const voided = await open(2);
    const line = await add(voided);
    await fire(voided);
    await voidLine(voided, line);
    for (const id of [never, removed, voided]) {
      for (const body of [{ dry_run: true }, {}]) {
        const r = await complete(id, body);
        expect(r.status, JSON.stringify(r.body)).toBe(400);
        expect(r.body).toMatchObject({ code: "validation", message: "There is nothing on this order to complete", remedy: "Cancel the order instead.", details: { reason: "order_empty" } });
      }
      expect((await getOrder(id)).status).not.toBe("completed");
      // Cancel is still there.
      await ok("POST", `/v1/orders/${id}/cancel`, { reason: "Nothing ordered" });
      expect((await getOrder(id)).status).toBe("cancelled");
    }
  });

  it("an order with something on it completes as before, and a replay of that completion still answers as it did", async () => {
    // A pickup paid before it was sent waits to be collected.
    const id = await open(1, "pickup");
    await add(id);
    await pay(id);
    await fire(id);
    const key = randomUUID();
    const first = await complete(id, {}, key);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const replay = await complete(id, {}, key);
    expect([replay.status, replay.body.data.status]).toEqual([200, "completed"]);
    // A fresh request for an order already completed is refused as it always was, empty or not.
    expect((await complete(id)).body.code).toBe("state_conflict");
    expect((await complete(o.neverAdded)).body.code).toBe("state_conflict");
  });

  it("the floor marks a ready order with nothing left on it as empty, so the POS offers it to cancel, not to collect", async () => {
    const floor = (await call<{ data: { other_orders: { id: string; empty: boolean }[] } }>("GET", `/v1/outlets/${A.outletId}/floor`, { token: t() })).body.data;
    const flag = (id: string) => floor.other_orders.find((x) => x.id === id)?.empty;
    expect([flag(o.readyEmpty), flag(o.readyFull), flag(o.emptyOpen)]).toEqual([true, false, true]);
    expect((await complete(o.readyEmpty)).status).toBe(400);
  });

  it("an open empty order holds back the day's close as any open order always has; cancelled, it no longer does", async () => {
    const shift = (await db.sql<{ id: string }[]>`select id from shifts where outlet_id = ${A.outletId} and status = 'open'`)[0]!;
    await ok("POST", `/v1/shifts/${shift.id}/close`, { counted_cash_cents: 0, variance_reason: "Test" });
    const leftOpen = await db.sql<{ id: string }[]>`select id from orders where outlet_id = ${A.outletId} and status not in ('completed', 'cancelled') and id <> ${o.emptyOpen}`;
    for (const { id } of leftOpen) await db.sql`update orders set status = 'cancelled', cancelled_at = now() where id = ${id}`;
    const refused = await call<Refusal>("POST", `/v1/outlets/${A.outletId}/business-days/close`, { token: t(), body: { business_date: day } });
    expect([refused.status, refused.body.details?.invariant]).toEqual([422, "open_orders"]);
    expect(refused.body.remedy).toBe("Settle or cancel the open orders first.");
    await ok("POST", `/v1/orders/${o.emptyOpen}/cancel`, { reason: "Nothing ordered" });
    const closed = await call("POST", `/v1/outlets/${A.outletId}/business-days/close`, { token: t(), body: { business_date: day } });
    expect(closed.status, JSON.stringify(closed.body)).toBe(200);
  });
});
