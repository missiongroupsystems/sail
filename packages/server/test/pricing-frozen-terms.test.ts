import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import "../src/modules.js";
import { buildApp, type App } from "../src/app.js";
import { withTransaction } from "../src/db/client.js";
import { repriceOrder } from "../src/services/orders.js";
import { logger } from "../src/logger.js";
import { api, freshDb, seedMerchant, type SeededMerchant, type TestDb } from "./helpers.js";

/**
 * An order part paid has its pricing frozen. A rule edited afterwards (a new kind, stacking, tax class, name or report
 * class) does not change that order: the frozen rule keeps the terms and the place it had at the first payment.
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

  it("a frozen rule whose stored snapshot no longer reads takes its frozen terms from its version row", async () => {
    const o = await partPaid("BadSnap", { "promo:ten": orderOff("Ten off", 1000) });
    expect((await o.edit("promo:ten", { name: "Spring deal" })).status).toBe(201);
    await db.sql`update order_adjustments set rule_snapshot = ${db.sql.json({ unreadable: true })} where order_id = ${o.orderId}`;
    const result = await withTransaction(() => repriceOrder(o.orderId));
    expect(result.warnings).toEqual([]);
    const after = (await o.must<{ data: Snap }>("GET", `/v1/orders/${o.orderId}`)).data;
    expect(bill(after)).toEqual(bill(o.paid));
  });

  it("a frozen rule whose terms cannot be read at all is logged for the server, never shown to staff, and the order still prices", async () => {
    const o = await partPaid("BadBoth", { "promo:ten": orderOff("Ten off", 1000) });
    expect((await o.edit("promo:ten", { name: "Spring deal" })).status).toBe(201);
    await db.sql`update order_adjustments set rule_snapshot = ${db.sql.json({ unreadable: true })} where order_id = ${o.orderId}`;
    // Version rows cannot be edited (a trigger refuses it): this damages one past the trigger, as a bad restore could.
    await db.sql.begin(async (q) => {
      await q`set local session_replication_role = replica`;
      await q`update pricing_rules set body = ${q.json({ unreadable: true })} where merchant_id = ${o.M.merchantId} and rule_key = 'promo:ten' and version = 1`;
    });
    const warn = vi.spyOn(logger, "warn");
    try {
      const result = await withTransaction(() => repriceOrder(o.orderId));
      expect(warn).toHaveBeenCalledWith({ order_id: o.orderId, rule_id: "promo:ten", frozen_version: 1, current_version: 2 }, expect.stringMatching(/frozen terms/));
      expect(result.warnings.filter((w) => /promo:ten|version|frozen/i.test(w))).toEqual([]);
      expect(result.totals.total).toBe(o.paid.totals.total);
    } finally {
      warn.mockRestore();
    }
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

/**
 * Reordering rules after an order's first payment never changes that order, whatever is dragged and however the
 * renumbering falls: every rule runs on it at the place it had at the first payment, a rule with no frozen result too.
 * The unpaid item is the $40 one (9% tax). F: $5 off each item on an order of $30 or more (frozen at the payment). E: 10%
 * off (never frozen). X: a discount whose minimum spend no order here reaches, there only to hold a place.
 */
// `legacy`: the same order with its stored places taken away, as an order frozen before they were stored reads.
describe.each([{ legacy: false }, { legacy: true }])("a reorder after the first payment never changes the order (legacy: $legacy)", ({ legacy }) => {
  const fiveEach = (extra: Record<string, unknown> = {}) => ({ kind: "discount", name: "Five each", calc: "fixed_per_unit", value: { type: "fixed", amount: 500 }, scope: { type: "all" }, application: "auto", report_class: "promo", conditions: { min_spend: { amount: 3000, basis: "order" } }, ...extra });
  const tenPct = (extra: Record<string, unknown> = {}) => ({ kind: "discount", name: "Ten pct", calc: "percent", value: { type: "fixed", amount: 1000 }, scope: { type: "all" }, application: "auto", report_class: "promo", ...extra });
  const never = (extra: Record<string, unknown> = {}) => fiveEach({ name: "Never", conditions: { min_spend: { amount: 9_000_000, basis: "order" } }, ...extra });

  type Full = Snap & { lines: { id: string; amounts: unknown; taxes: unknown }[]; checks: unknown[] };
  /** Everything the order owes and shows: totals and tax, each line's amounts, every adjustment row (id, version, order, amounts) and the bills. */
  const whole = (s: Snap) => {
    const f = s as Full;
    return { ...bill(s), totals: f.totals, lines: f.lines.map((l) => ({ id: l.id, amounts: l.amounts, taxes: l.taxes })), checks: f.checks };
  };
  const unpaid = (s: Snap) => (s as Full).lines.map((l) => (l.amounts as { total: number }).total)[1];

  /** Freeze an order with `rules`, reorder the line discounts to `order`, and read the order before and after. */
  const reorder = async (name: string, rules: Record<string, Record<string, unknown>>, order: string[]) => {
    const o = await partPaid(`${name}${legacy ? "Legacy" : ""}`, rules, { prices: [2000, 4000], live: ["promo:e"] });
    const [places] = await db.sql<{ p: { frozen_at: string; places: unknown[] } | null; at: Date }[]>`select frozen_rule_places as p, pricing_frozen_at as at from orders where id = ${o.orderId}`;
    expect(places!.p!.places).toHaveLength(Object.keys(rules).length);
    expect(Date.parse(places!.p!.frozen_at)).toBe(places!.at.getTime());
    if (legacy) await db.sql`update orders set frozen_rule_places = null where id = ${o.orderId}`;
    const before = await o.reprice();
    const wasRows = await o.stored();
    const all = (await call<{ data: Version[] }>("GET", "/v1/pricing-rules", { token: o.t })).body.data;
    const seen = Object.fromEntries(all.filter((v) => v.status === "active").map((v) => [v.rule_key, v.version]));
    const r = await call<{ data: { changes: { rule_key: string; from: number; to: number }[] } }>("POST", "/v1/pricing-rules/order", { token: o.t, body: { kind: "discount", order, seen } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const after = await o.reprice();
    const now = (await call<{ data: Version[] }>("GET", "/v1/pricing-rules", { token: o.t })).body.data;
    const priorities = Object.fromEntries(now.filter((v) => v.status === "active").map((v) => [v.rule_key, v.body.priority]));
    return { before, after, wasRows, rows: await o.stored(), priorities, reprice: o.reprice };
  };

  it("F dragged up past a live rule, which the reorder renumbers (E 50 -> 70): the order is unchanged", async () => {
    const r = await reorder("UpPast", { "promo:e": tenPct(), "promo:f": fiveEach({ stacking: "exclusive" }) }, ["promo:f", "promo:e"]);
    expect(r.priorities).toEqual({ "promo:e": 70, "promo:f": 60 });
    // E then F: 4000 - 400 - 500 = 3100 + 9% = 3379.
    expect(unpaid(r.before)).toBe(3379);
    expect(whole(r.after)).toEqual(whole(r.before));
    expect(r.rows).toEqual(r.wasRows);
    // And it stays so at every later reprice.
    expect(whole(await r.reprice())).toEqual(whole(r.before));
  });

  it("F dragged down past E among packed numbers, which renumbers E (11 -> 5): the order is unchanged", async () => {
    const r = await reorder(
      "Packed",
      { "promo:a": never({ priority: 0 }), "promo:f": fiveEach({ priority: 10 }), "promo:e": tenPct({ stacking: "exclusive", priority: 11 }), "promo:b": never({ priority: 12 }) },
      ["promo:a", "promo:e", "promo:f", "promo:b"],
    );
    expect(r.priorities).toEqual({ "promo:a": 0, "promo:e": 5, "promo:f": 10, "promo:b": 12 });
    // F then E: 4000 - 500 - 350 = 3150 + 9% = 3434.
    expect(unpaid(r.before)).toBe(3434);
    expect(whole(r.after)).toEqual(whole(r.before));
    expect(r.rows).toEqual(r.wasRows);
  });

  it("a live rule dragged above a frozen one: the order is unchanged", async () => {
    const r = await reorder("LiveUp", { "promo:f": fiveEach({ stacking: "exclusive" }), "promo:x": never(), "promo:e": tenPct() }, ["promo:e", "promo:f", "promo:x"]);
    expect(r.priorities["promo:e"]).toBeLessThan(50);
    expect(r.priorities).toMatchObject({ "promo:f": 50, "promo:x": 60 });
    // F blocks E: 4000 - 500 = 3500 + 9% = 3815.
    expect(unpaid(r.before)).toBe(3815);
    expect(whole(r.after)).toEqual(whole(r.before));
    expect(r.rows).toEqual(r.wasRows);
  });

  it("a live rule dragged below a frozen one: the order is unchanged", async () => {
    const r = await reorder("LiveDown", { "promo:e": tenPct(), "promo:f": fiveEach({ stacking: "exclusive" }), "promo:x": never() }, ["promo:f", "promo:e", "promo:x"]);
    expect(r.priorities).toMatchObject({ "promo:f": 60, "promo:x": 70 });
    expect(r.priorities["promo:e"]).toBeGreaterThan(60);
    expect(unpaid(r.before)).toBe(3379);
    expect(whole(r.after)).toEqual(whole(r.before));
    expect(r.rows).toEqual(r.wasRows);
  });
});

/**
 * The place a rule had at the first payment is stored with the order (`frozen_rule_places`), never worked out again from
 * the times of its versions: a version that claims to have started before the payment, but was not there when it was
 * taken, moves nothing. The unpaid item is $100 (9% tax). A: 10% off, B: 30% off, both exclusive; A comes first, so the
 * unpaid item is 10000 - 1000 = 9000 + 9% = 9810. B first would make it 7000 + 9% = 7630.
 */
describe("a version dated before the first payment but written after it", () => {
  const pct = (name: string, amount: number, extra: Record<string, unknown> = {}) => ({ kind: "discount", name, calc: "percent", value: { type: "fixed", amount }, scope: { type: "all" }, application: "auto", report_class: "promo", stacking: "exclusive", ...extra });
  type Full = Snap & { lines: { id: string; amounts: { total: number }; taxes: unknown }[]; checks: unknown[] };
  const whole = (s: Snap) => {
    const f = s as Full;
    return { ...bill(s), totals: f.totals, lines: f.lines.map((l) => ({ id: l.id, amounts: l.amounts, taxes: l.taxes })), checks: f.checks };
  };
  const unpaid = (s: Snap) => (s as Full).lines[1]!.amounts.total;
  const frozenAt = async (orderId: string) => (await db.sql<{ at: Date }[]>`select pricing_frozen_at as at from orders where id = ${orderId}`)[0]!.at;

  it("a reorder that took its time before the payment and committed after it (its version starts before the payment): the order is unchanged", async () => {
    const o = await partPaid("Race", { "promo:a10": pct("A10", 1000), "promo:b30": pct("B30", 3000) }, { prices: [2000, 10000], live: ["promo:a10", "promo:b30"] });
    const before = await o.reprice();
    expect(unpaid(before)).toBe(9810);
    const rows = await o.stored();
    // What the late reorder leaves: B moved ahead of A, effective from a moment before the payment.
    const at = new Date((await frozenAt(o.orderId)).getTime() - 1);
    const [b] = await db.sql<{ version: number; body: Record<string, unknown> }[]>`select version, body from pricing_rules where merchant_id = ${o.M.merchantId} and rule_key = 'promo:b30' order by version desc limit 1`;
    await db.sql`update pricing_rules set status = 'superseded' where merchant_id = ${o.M.merchantId} and rule_key = 'promo:b30'`;
    await db.sql`insert into pricing_rules (merchant_id, rule_key, version, status, effective_from, created_at, body, note) values (${o.M.merchantId}, 'promo:b30', ${b!.version + 1}, 'active', ${at}, ${at}, ${db.sql.json({ ...b!.body, priority: -100, version: b!.version + 1 })}, 'Order changed')`;
    const after = await o.reprice();
    expect(unpaid(after)).toBe(9810);
    expect(whole(after)).toEqual(whole(before));
    expect(await o.stored()).toEqual(rows);
  });

  const rules = { "promo:a10": pct("A10", 1000), "promo:b30": pct("B30", 3000) };
  const opts = { prices: [2000, 10000] as [number, number], live: ["promo:a10", "promo:b30"] };
  /** Put the discounts in `order` through the back office's route. */
  const reorder = async (t: string, order: string[]) => {
    const all = (await call<{ data: Version[] }>("GET", "/v1/pricing-rules", { token: t })).body.data;
    const seen: Record<string, number> = {};
    for (const v of all.filter((x) => x.body.kind === "discount" && !x.archived)) seen[v.rule_key] = Math.max(seen[v.rule_key] ?? 0, v.version);
    const r = await call("POST", "/v1/pricing-rules/order", { token: t, body: { kind: "discount", order, seen } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  };
  const places = async (orderId: string) => (await db.sql<{ p: { frozen_at: string; places: unknown[] } | null; a: unknown[] | null }[]>`select frozen_rule_places as p, frozen_adjustments as a from orders where id = ${orderId}`)[0]!;

  it("two reorders in a row: the order is unchanged", async () => {
    const o = await partPaid("TwoMoves", rules, opts);
    const before = await o.reprice();
    const rows = await o.stored();
    await reorder(o.t, ["promo:b30", "promo:a10"]);
    expect(whole(await o.reprice())).toEqual(whole(before));
    await reorder(o.t, ["promo:a10", "promo:b30"]);
    await reorder(o.t, ["promo:b30", "promo:a10"]);
    const after = await o.reprice();
    expect(unpaid(after)).toBe(9810);
    expect(whole(after)).toEqual(whole(before));
    expect(await o.stored()).toEqual(rows);
  });

  it("a reorder, then an edit: the edit reaches the unpaid item at the place stored at the payment; a move after it changes nothing", async () => {
    const o = await partPaid("MoveEdit", rules, opts);
    await reorder(o.t, ["promo:b30", "promo:a10"]);
    expect((await o.edit("promo:a10", { value: { type: "fixed", amount: 2000 } })).status).toBe(201);
    const edited = await o.reprice();
    // A is still first, now 20% off: 10000 - 2000 = 8000 + 9% = 8720.
    expect(unpaid(edited)).toBe(8720);
    const latest = Math.max(...(await db.sql<{ version: number }[]>`select version from pricing_rules where merchant_id = ${o.M.merchantId} and rule_key = 'promo:a10'`).map((r) => r.version));
    // The paid bill keeps its row under version 1; the unpaid item's row is the edit's.
    expect(edited.adjustments.filter((a) => a.rule_key === "promo:a10").map((a) => a.rule_version)).toEqual([1, latest]);
    const rows = await o.stored();
    // A save that only moves A, after the edit, keeps the edit's row.
    expect((await o.edit("promo:a10", { priority: 9999 })).status).toBe(201);
    const after = await o.reprice();
    expect(whole(after)).toEqual(whole(edited));
    expect(await o.stored()).toEqual(rows);
  });

  it("a rule written after the payment, then dragged to the top: it keeps the place it was written at", async () => {
    const o = await partPaid("NewAfter", rules, opts);
    expect((await call("POST", "/v1/pricing-rules", { token: o.t, body: { rule_key: "promo:c50", body: pct("C50", 5000) } })).status).toBe(201);
    const before = await o.reprice();
    // Written last among the discounts: A, first, still blocks it.
    expect(unpaid(before)).toBe(9810);
    const rows = await o.stored();
    await reorder(o.t, ["promo:c50", "promo:a10", "promo:b30"]);
    const after = await o.reprice();
    expect(whole(after)).toEqual(whole(before));
    expect(await o.stored()).toEqual(rows);
  });

  it("a void of the only payment, and a reopen, clear the stored places with the rest of the freeze", async () => {
    const o = await partPaid("VoidPlaces", rules, opts);
    expect((await places(o.orderId)).p!.places).toEqual(expect.arrayContaining([expect.objectContaining({ rule_id: "promo:a10" }), expect.objectContaining({ rule_id: "promo:b30" })]));
    const [pay] = await db.sql<{ id: string }[]>`select id from payments where order_id = ${o.orderId}`;
    const v = await call("POST", `/v1/payments/${pay!.id}/void`, { token: o.t, body: { reason: "wrong bill" } });
    expect(v.status, JSON.stringify(v.body)).toBe(200);
    expect(await places(o.orderId)).toEqual({ p: null, a: null });

    // Paid in full (it completes), then reopened.
    const card = (await db.sql<{ id: string }[]>`select id from tender_types where merchant_id = ${o.M.merchantId} and name = 'Card'`)[0]!.id;
    for (const c of (await o.must<{ data: { checks: { id: string; balance: number }[] } }>("GET", `/v1/orders/${o.orderId}`)).data.checks) {
      if (c.balance > 0) await o.must("POST", `/v1/checks/${c.id}/payments`, { payment_id: randomUUID(), tender_type_id: card, amount: c.balance });
    }
    expect((await places(o.orderId)).p).not.toBeNull();
    const r = await call("POST", `/v1/orders/${o.orderId}/reopen`, { token: o.t, body: { reason: "wrong table" } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await places(o.orderId)).toEqual({ p: null, a: null });
  });

  it("a stored version of a live rule that does not read is logged for the server, and the order still prices", async () => {
    const o = await partPaid("BadVersion", rules, opts);
    const before = await o.reprice();
    await reorder(o.t, ["promo:b30", "promo:a10"]);
    // The version the reorder replaced (version 1 of the rule it moved): a trigger refuses the edit, as in the test above.
    const [moved] = await db.sql<{ k: string }[]>`select rule_key as k from pricing_rules where merchant_id = ${o.M.merchantId} and version = 2`;
    await db.sql.begin(async (q) => {
      await q`set local session_replication_role = replica`;
      await q`update pricing_rules set body = ${q.json({ unreadable: true })} where merchant_id = ${o.M.merchantId} and rule_key = ${moved!.k} and version = 1`;
    });
    const warn = vi.spyOn(logger, "warn");
    try {
      const result = await withTransaction(() => repriceOrder(o.orderId));
      expect(warn).toHaveBeenCalledWith({ order_id: o.orderId, rule_id: moved!.k, version: 1 }, expect.stringMatching(/could not be read/));
      expect(result.totals.total).toBe(before.totals.total);
    } finally {
      warn.mockRestore();
    }
  });

  it("a save through the API with its own priority, dated back before the payment: the order is unchanged", async () => {
    const o = await partPaid("Backdated", { "promo:a10": pct("A10", 1000), "promo:b30": pct("B30", 3000) }, { prices: [2000, 10000], live: ["promo:a10", "promo:b30"] });
    const before = await o.reprice();
    expect(unpaid(before)).toBe(9810);
    const rows = await o.stored();
    const at = new Date((await frozenAt(o.orderId)).getTime() - 1);
    const r = await call("POST", "/v1/pricing-rules", { token: o.t, body: { rule_key: "promo:b30", body: { ...pct("B30", 3000), priority: -100 }, effective_from: at.toISOString() } });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const after = await o.reprice();
    expect(unpaid(after)).toBe(9810);
    expect(whole(after)).toEqual(whole(before));
    expect(await o.stored()).toEqual(rows);
  });

  it("a rule key archived before the payment and made again after it: it runs at its new place, under its new version", async () => {
    const o = await partPaid("Remade", { "promo:a10": pct("A10", 1000, { priority: 10 }) }, opts);
    // B was ahead of A (5) and archived before the payment, so it priced nothing then and has no stored place.
    const at = (await frozenAt(o.orderId)).getTime();
    const [t1, t2] = [new Date(at - 3_600_000), new Date(at - 60_000)];
    await db.sql`insert into pricing_rules (merchant_id, rule_key, version, status, effective_from, created_at, archived_at, body, note) values (${o.M.merchantId}, 'promo:b30', 1, 'archived', ${t1}, ${t1}, ${t2}, ${db.sql.json({ ...pct("B30", 3000), priority: 5, id: "promo:b30", version: 1 })}, 'seed')`;
    // Made again after the payment with the same key: the create route numbers it 2 and puts it last.
    expect((await call("POST", "/v1/pricing-rules", { token: o.t, body: { rule_key: "promo:b30", body: pct("B30", 3000) } })).status).toBe(201);
    const [made] = await db.sql<{ version: number; priority: number }[]>`select version, (body->>'priority')::int as priority from pricing_rules where merchant_id = ${o.M.merchantId} and rule_key = 'promo:b30' and archived_at is null`;
    expect(made!.version).toBe(2);
    expect(made!.priority).toBeGreaterThan(10);
    // A still comes first: 10000 - 1000 = 9000 + 9% = 9810 (B ahead at its archived place would make it 7630).
    const after = await o.reprice();
    expect(unpaid(after)).toBe(9810);
    expect(after.adjustments.filter((a) => a.rule_key === "promo:b30")).toEqual([]);
  });

  it("places left by an earlier freeze (an older server voided and froze the order again) are not read", async () => {
    const o = await partPaid("Stale", rules, opts);
    expect(unpaid(await o.reprice())).toBe(9810);
    const first = (await places(o.orderId)).p;
    const [pay] = await db.sql<{ id: string }[]>`select id from payments where order_id = ${o.orderId}`;
    expect((await call("POST", `/v1/payments/${pay!.id}/void`, { token: o.t, body: { reason: "wrong bill" } })).status).toBe(200);
    await reorder(o.t, ["promo:b30", "promo:a10"]);
    // The second payment prices with B first: 10000 - 3000 = 7000 + 9% = 7630.
    const card = (await db.sql<{ id: string }[]>`select id from tender_types where merchant_id = ${o.M.merchantId} and name = 'Card'`)[0]!.id;
    const bill1 = (await o.must<{ data: { checks: { id: string }[] } }>("GET", `/v1/orders/${o.orderId}`)).data.checks[0]!.id;
    await o.must("POST", `/v1/checks/${bill1}/payments`, { payment_id: randomUUID(), tender_type_id: card, amount: 500 });
    const second = await o.reprice();
    expect(unpaid(second)).toBe(7630);
    // An older server, which does not know the column, leaves the first freeze's places with the second freeze.
    await db.sql`update orders set frozen_rule_places = ${db.sql.json(first as unknown as Parameters<typeof db.sql.json>[0])} where id = ${o.orderId}`;
    const after = await o.reprice();
    expect(unpaid(after)).toBe(7630);
    expect(whole(after)).toEqual(whole(second));
  });

  it("stored places that do not read are logged for the server, and the order prices as an older order does", async () => {
    const o = await partPaid("BadPlaces", rules, opts);
    const before = await o.reprice();
    await db.sql`update orders set frozen_rule_places = ${db.sql.json({ unreadable: true })} where id = ${o.orderId}`;
    const warn = vi.spyOn(logger, "warn");
    try {
      const result = await withTransaction(() => repriceOrder(o.orderId));
      expect(warn).toHaveBeenCalledWith({ order_id: o.orderId }, expect.stringMatching(/could not be read/));
      expect(result.totals.total).toBe(before.totals.total);
    } finally {
      warn.mockRestore();
    }
  });
});
