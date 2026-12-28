import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "../src/modules.js";
import { buildApp, type App } from "../src/app.js";
import { withTransaction } from "../src/db/client.js";
import { repriceOrder } from "../src/services/orders.js";
import { api, freshDb, seedMerchant, type SeededMerchant, type TestDb } from "./helpers.js";

/**
 * An order part paid has its pricing frozen. A rule edited afterwards (a new kind, stacking, tax class, name or report
 * class) does not change that order: the frozen rule keeps the terms it had at the first payment and only takes its
 * new place in the order.
 */
let db: TestDb;
let app: App;
let call: ReturnType<typeof api>["call"];

type Adj = { id: string; rule_key: string; rule_version: number; name: string; kind: string; level: string; report_class: string; tax_class_id: string | null; frozen: boolean; total: number; tax_total: number; lines: { line_id: string; amount: number; tax_amount: number }[] };
type Snap = { id: string; balance: number; totals: { total: number; tax_total: number; discount_total: number; fee_total: number }; checks: { id: string }[]; adjustments: Adj[] };
type Version = { rule_key: string; version: number; status: string; archived: boolean; body: Record<string, unknown> & { kind: string; priority: number } };

beforeAll(async () => {
  db = await freshDb();
  app = buildApp();
  call = api(app).call;
});
afterAll(async () => {
  await db.drop();
});

const orderOff = (name: string, amount: number, extra: Record<string, unknown> = {}) => ({ kind: "discount", name, calc: "fixed_per_order", value: { type: "fixed", amount }, scope: { type: "all" }, application: "auto", report_class: "promo", ...extra });
const packing = (M: SeededMerchant) => ({ kind: "fee", name: "Packing", calc: "fixed_per_order", value: { type: "fixed", amount: 200 }, scope: { type: "all" }, application: "auto", report_class: "packaging_fee", tax_class_id: M.taxClassIds.standard });

/**
 * A merchant with `rules`, and an order of a $40 and a $20 item (9% tax) on two bills with $5 of the first paid: its pricing
 * is frozen. `prices` swaps the items (the first is on the paid bill); `live` names rules that never freeze.
 */
async function partPaid(name: string, rules: Record<string, Record<string, unknown> | ((M: SeededMerchant) => Record<string, unknown>)>, opts: { prices?: [number, number]; live?: string[] } = {}) {
  const M = await seedMerchant(db.sql, name);
  const t = M.admin.token;
  const must = async <T,>(method: string, path: string, body?: unknown): Promise<T> => {
    const r = await call<T>(method, path, { token: t, body });
    if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  };
  const [p1, p2, menu, card] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const [price1, price2] = opts.prices ?? [4000, 2000];
  for (const [id, price] of [[p1, price1], [p2, price2]] as const) await must("POST", "/v1/products", { id, name: `Item ${price}`, price });
  await must("POST", "/v1/menus", { id: menu, brand_id: M.brandId, name: "M", sections: [{ name: "All", items: [p1, p2].map((product_id) => ({ product_id })) }] });
  await must("POST", "/v1/channel-links", { id: randomUUID(), channel: "pos", outlet_id: M.outletId, brand_id: M.brandId, menu_id: menu });
  await must("POST", "/v1/printers", { outlet_id: M.outletId, name: "K", ip: "10.0.0.1", is_default_kitchen: true });
  await must("POST", "/v1/tender-types", { id: card, name: "Card", is_terminal: true });
  for (const [rule_key, body] of Object.entries(rules)) await must("POST", "/v1/pricing-rules", { rule_key, body: typeof body === "function" ? body(M) : body });

  const orderId = randomUUID();
  await must("POST", "/v1/orders", { order_id: orderId, order_type: "takeaway", takeaway_ref: "T", outlet_id: M.outletId, brand_id: M.brandId });
  await must("POST", `/v1/orders/${orderId}/lines`, { lines: [p1, p2].map((product_id) => ({ line_id: randomUUID(), product_id, quantity: 1 })) });
  await must("POST", `/v1/orders/${orderId}/fire`, {});
  // Two bills, one item each: paying part of Bill 1 freezes pricing while Bill 2's item is still unpaid and is re-priced
  // from the frozen set whenever the order changes.
  const one = (await must<{ data: Snap & { lines: { id: string }[] } }>("POST", `/v1/orders/${orderId}/checks/allocate`, { moves: [], add_checks: 1 })).data;
  await must("POST", `/v1/orders/${orderId}/checks/allocate`, { moves: [{ line_id: one.lines[1]!.id, check_ids: [one.checks[1]!.id] }] });
  const before = (await must<{ data: Snap }>("GET", `/v1/orders/${orderId}`)).data;
  await must("POST", `/v1/checks/${before.checks[0]!.id}/payments`, { payment_id: randomUUID(), tender_type_id: card, amount: 500 });
  const paid = (await must<{ data: Snap }>("GET", `/v1/orders/${orderId}`)).data;
  for (const a of paid.adjustments) expect(a.frozen, a.rule_key).toBe(!opts.live?.includes(a.rule_key));

  /** Save a new version of a rule through the API, as the back office does (no priority: it keeps its place). */
  const edit = async (key: string, change: Record<string, unknown>) => {
    const all = (await call<{ data: Version[] }>("GET", "/v1/pricing-rules", { token: t })).body.data;
    const { priority: _p, id: _i, version: _v, ...body } = all.find((v) => v.rule_key === key && v.status === "active")!.body;
    return call<{ code?: string; message?: string }>("POST", "/v1/pricing-rules", { token: t, body: { rule_key: key, body: { ...body, ...change } } });
  };
  /** Re-price the order (as any change to it does) and read it back. */
  const reprice = async () => {
    await withTransaction(() => repriceOrder(orderId));
    return (await must<{ data: Snap }>("GET", `/v1/orders/${orderId}`)).data;
  };
  const stored = async () => db.sql<{ id: string; rule_key: string; rule_version: number; rule_snapshot: Record<string, unknown> }[]>`select id, rule_key, rule_version, rule_snapshot from order_adjustments where order_id = ${orderId} order by sort`;
  return { M, t, orderId, paid, edit, reprice, stored, must };
}

/** What a paid bill's reader sees of an order: its totals and every adjustment row, as a report groups them. */
const bill = (s: Snap) => ({
  totals: { total: s.totals.total, tax_total: s.totals.tax_total, discount_total: s.totals.discount_total, fee_total: s.totals.fee_total },
  adjustments: s.adjustments.map((a) => ({ id: a.id, rule_key: a.rule_key, rule_version: a.rule_version, name: a.name, kind: a.kind, level: a.level, report_class: a.report_class, tax_class_id: a.tax_class_id, total: a.total, tax_total: a.tax_total, lines: a.lines.map((l) => `${l.line_id} ${l.amount} ${l.tax_amount}`).sort() })),
});

describe("a rule edited after an order's first payment", () => {
  it("a second discount made exclusive does not take the frozen $5 off", async () => {
    const o = await partPaid("Excl", { "promo:ten": orderOff("Ten off", 1000), "promo:five": orderOff("Five off", 500) });
    expect(o.paid.totals.total).toBe(4905);
    expect((await o.edit("promo:ten", { stacking: "exclusive" })).status).toBe(201);
    const after = await o.reprice();
    expect(bill(after)).toEqual(bill(o.paid));
  });

  it("a frozen fee whose tax class changes keeps the tax it had", async () => {
    const o = await partPaid("FeeTax", { "fee:packing": packing });
    expect(o.paid.totals.total).toBe(6758);
    expect((await o.edit("fee:packing", { tax_class_id: null })).status).toBe(201);
    const after = await o.reprice();
    expect(bill(after)).toEqual(bill(o.paid));
  });

  it("a rename or a new report class does not relabel the frozen adjustment; the stored row keeps its id and its snapshot", async () => {
    const o = await partPaid("Rename", { "promo:ten": orderOff("Ten off", 1000) });
    expect(o.paid.totals.total).toBe(5450);
    const was = await o.stored();
    expect(was).toHaveLength(1);
    expect(was[0]!.rule_snapshot).toMatchObject({ id: "promo:ten", version: 1, name: "Ten off", report_class: "promo" });
    expect((await o.edit("promo:ten", { name: "Spring deal", report_class: "comp" })).status).toBe(201);
    const after = await o.reprice();
    expect(bill(after)).toEqual(bill(o.paid));
    // The row is the same row (a paid bill's allocations and refunds name it by id) and still holds the terms it was frozen with.
    const now = await o.stored();
    expect(now).toEqual(was);
  });

  it("a reorder still keeps the frozen discount, which keeps its frozen place", async () => {
    const o = await partPaid("Moved", { "promo:ten": orderOff("Ten off", 1000), "promo:five": orderOff("Five off", 500) });
    const was = await o.stored();
    const all = (await call<{ data: Version[] }>("GET", "/v1/pricing-rules", { token: o.t })).body.data;
    const seen = Object.fromEntries(all.map((v) => [v.rule_key, v.version]));
    const r = await call("POST", "/v1/pricing-rules/order", { token: o.t, body: { kind: "discount", order: ["promo:five", "promo:ten"], seen } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const after = await o.reprice();
    expect(after.totals).toEqual(o.paid.totals);
    expect(after.adjustments.map((a) => [a.rule_key, a.rule_version, a.total])).toEqual([
      ["promo:ten", 1, -1000],
      ["promo:five", 1, -500],
    ]);
    // Each row is still the row it was, with the snapshot of the version it was frozen under (its old place included).
    const byKey = (rows: Awaited<ReturnType<typeof o.stored>>) => Object.fromEntries(rows.map((x) => [x.rule_key, x]));
    expect(byKey(await o.stored())).toEqual(byKey(was));
  });

  it("a frozen rule whose snapshot no longer reads prices with its current terms and says so, and the order still prices", async () => {
    const o = await partPaid("BadSnap", { "promo:ten": orderOff("Ten off", 1000) });
    expect((await o.edit("promo:ten", { name: "Spring deal" })).status).toBe(201);
    await db.sql`update order_adjustments set rule_snapshot = ${db.sql.json({ unreadable: true })} where order_id = ${o.orderId}`;
    const result = await withTransaction(() => repriceOrder(o.orderId));
    expect(result.warnings).toContain("frozen terms of rule promo:ten version 1 could not be read; priced with its current terms (version 2)");
  });

  it("a discount cannot become a fee: a new version of a rule keeps its kind, and the frozen order is unchanged", async () => {
    const o = await partPaid("Kind", { "promo:ten": orderOff("Ten off", 1000) });
    expect(o.paid.totals.total).toBe(5450);
    const r = await o.edit("promo:ten", { kind: "fee", tax_class_id: null, report_class: "other" });
    expect(r.status, JSON.stringify(r.body)).toBe(400);
    expect(r.body.message).toMatch(/discount/i);
    const after = await o.reprice();
    expect(bill(after)).toEqual(bill(o.paid));
  });

  it("a frozen discount whose rule did turn into a fee (a version written before saves were checked) is still the discount it was", async () => {
    const o = await partPaid("KindOld", { "promo:ten": orderOff("Ten off", 1000) });
    // Written straight to the table, as an older server let a save do.
    await db.sql`insert into pricing_rules (merchant_id, rule_key, version, status, effective_from, body, note, created_by)
      select merchant_id, rule_key, 2, 'active', now(), (body - 'level') || ${db.sql.json({ kind: "fee", version: 2, tax_class_id: null, report_class: "other" })}, 'kind', created_by from pricing_rules where merchant_id = ${o.M.merchantId} and rule_key = 'promo:ten'`;
    await db.sql`update pricing_rules set status = 'superseded' where merchant_id = ${o.M.merchantId} and rule_key = 'promo:ten' and version = 1`;
    const after = await o.reprice();
    expect(bill(after)).toEqual(bill(o.paid));
  });
});

/**
 * A frozen rule keeps its place in the order as well as its terms: a line discount runs beside live line discounts, and
 * an exclusive one blocks every discount after it, so a reorder must not move a frozen rule past a live one.
 */
describe("a frozen rule dragged past a live one", () => {
  // The unpaid item is the $40 one. F: $5 off each item on an order of $30 or more (frozen). E: 10% off (never frozen).
  const fiveEach = (extra: Record<string, unknown> = {}) => ({ kind: "discount", name: "Five each", calc: "fixed_per_unit", value: { type: "fixed", amount: 500 }, scope: { type: "all" }, application: "auto", report_class: "promo", conditions: { min_spend: { amount: 3000, basis: "order" } }, ...extra });
  const tenPct = (extra: Record<string, unknown> = {}) => ({ kind: "discount", name: "Ten pct", calc: "percent", value: { type: "fixed", amount: 1000 }, scope: { type: "all" }, application: "auto", report_class: "promo", ...extra });
  const dragged = async (rules: Record<string, Record<string, unknown>>) => {
    const o = await partPaid(`Drag${Object.values(rules)[0]!.stacking ?? "s"}`, rules, { prices: [2000, 4000], live: ["promo:e"] });
    const before = await o.reprice();
    const all = (await call<{ data: Version[] }>("GET", "/v1/pricing-rules", { token: o.t })).body.data;
    const seen = Object.fromEntries(all.map((v) => [v.rule_key, v.version]));
    const r = await call("POST", "/v1/pricing-rules/order", { token: o.t, body: { kind: "discount", order: ["promo:e", "promo:f"], seen } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const after = await o.reprice();
    return { before, after };
  };
  const rows = (s: Snap) => s.adjustments.map((a) => [a.rule_key, a.frozen, a.total, a.tax_total]);

  it("a stackable frozen discount dragged below a live exclusive one still takes its $5 off the unpaid item", async () => {
    const { before, after } = await dragged({ "promo:f": fiveEach(), "promo:e": tenPct({ stacking: "exclusive" }) });
    // Paid $20 item: 2000 - 500 - 150 = 1350 + 9% = 1472 (rounded per line); unpaid $40 item: 4000 - 500 - 350 = 3150 + 9% = 3434.
    expect(before.totals.total).toBe(1472 + 3434);
    expect(rows(before)).toEqual([
      ["promo:f", true, -1000, 0],
      ["promo:e", false, -500, 0],
    ]);
    expect(after.totals).toEqual(before.totals);
    expect(rows(after)).toEqual(rows(before));
    expect(bill(after)).toEqual(bill(before));
  });

  it("an exclusive frozen discount dragged below a live stackable one still blocks it", async () => {
    const { before, after } = await dragged({ "promo:f": fiveEach({ stacking: "exclusive" }), "promo:e": tenPct() });
    // F blocks E on both items: 1500 + 9% = 1635; 3500 + 9% = 3815.
    expect(before.totals.total).toBe(1635 + 3815);
    expect(after.totals).toEqual(before.totals);
    expect(rows(after)).toEqual(rows(before));
    expect(bill(after)).toEqual(bill(before));
  });
});
