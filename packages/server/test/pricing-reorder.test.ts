import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SEED_RULE_IDS, sortRules } from "@sail/shared";
import "../src/modules.js";
import { buildApp, type App } from "../src/app.js";
import { withTransaction } from "../src/db/client.js";
import { activateDueRules, activeRules, reorderRules, seedRulesForMerchant } from "../src/services/pricing-rules.js";
import { api, freshDb, seedMerchant, type SeededMerchant, type TestDb, sgSeedRules } from "./helpers.js";

/** The order of pricing rules: set by dragging in the back office, stored as each rule's priority. */
let db: TestDb;
let app: App;
let A: SeededMerchant;
let call: ReturnType<typeof api>["call"];

type Version = { rule_key: string; version: number; status: string; effective_from: string; body: { kind: string; name: string; priority: number }; archived: boolean; note: string | null };

const discount = (name: string, extra: Record<string, unknown> = {}) => ({ kind: "discount", name, calc: "percent", value: { type: "fixed", amount: 500 }, scope: { type: "all" }, application: "manual", min_role: "manager", report_class: "promo", ...extra });

async function versions() {
  return (await call<{ data: Version[] }>("GET", "/v1/pricing-rules", { token: A.admin.token })).body.data;
}

/** The discounts as the list shows them and the register applies them, and what the caller would send as `seen`. */
async function discounts() {
  const all = await versions();
  const keys = [...new Set(all.map((v) => v.rule_key))].filter((k) => all.some((v) => v.rule_key === k && !v.archived));
  const rows = keys
    .map((k) => {
      const list = all.filter((v) => v.rule_key === k);
      const listed = list.find((v) => v.status === "active") ?? list.filter((v) => v.status === "scheduled").sort((a, b) => b.version - a.version)[0] ?? list[0]!;
      return { id: k, priority: listed.body.priority, kind: listed.body.kind, latest: Math.max(...list.map((v) => v.version)) };
    })
    .filter((r) => r.kind === "discount");
  return { order: sortRules(rows).map((r) => r.id), seen: Object.fromEntries(rows.map((r) => [r.id, r.latest])), rows };
}

const reorder = (token: string, body: unknown) => call<{ data: { changed: { rule_key: string; from: number; to: number }[] }; events: unknown[]; code?: string }>("POST", "/v1/pricing-rules/order", { token, body });

beforeAll(async () => {
  db = await freshDb();
  app = buildApp();
  call = api(app).call;
  A = await seedMerchant(db.sql, "Alpha");
  await withTransaction(() => seedRulesForMerchant(A.merchantId, sgSeedRules(A)));
});
afterAll(async () => {
  await db.drop();
});

describe("pricing rule order", () => {
  it("a new rule saved without a priority goes last among its kind; an edit without one keeps its place", async () => {
    const before = await discounts();
    const maxBefore = Math.max(...before.rows.map((r) => r.priority));
    const created = await call<{ data: Version }>("POST", "/v1/pricing-rules", { token: A.admin.token, body: { rule_key: "promo:last", body: discount("Last") } });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.data.body.priority).toBeGreaterThan(maxBefore);
    expect((await discounts()).order.at(-1)).toBe("promo:last");

    const first = before.order[0]!;
    const firstPriority = before.rows.find((r) => r.id === first)!.priority;
    const current = (await versions()).find((v) => v.rule_key === first && v.status === "active")!;
    const { priority: _drop, ...rest } = current.body;
    const edited = await call<{ data: Version }>("POST", "/v1/pricing-rules", { token: A.admin.token, body: { rule_key: first, body: { ...rest, name: `${rest.name} (edited)` } } });
    expect(edited.status, JSON.stringify(edited.body)).toBe(201);
    expect(edited.body.data.body.priority).toBe(firstPriority);
  });

  it("moves a discount to the top with one new version, in the order the register applies, and writes the audit log", async () => {
    const { order, seen } = await discounts();
    const wanted = [order.at(-1)!, ...order.slice(0, -1)];
    const r = await reorder(A.admin.token, { kind: "discount", order: wanted, seen });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.data.changed.map((c) => c.rule_key)).toEqual([order.at(-1)]);
    expect(r.body.events).toHaveLength(1);
    expect((await discounts()).order).toEqual(wanted);

    const live = await withTransaction(() => activeRules(A.merchantId, new Date()));
    expect(sortRules(live.filter((x) => x.kind === "discount")).map((x) => x.id)).toEqual(wanted);

    const audit = await call<{ data: { action: string; details: Record<string, unknown> }[] }>("GET", "/v1/audit?action=pricing_rules.reorder", { token: A.admin.token });
    expect(audit.status).toBe(200);
    // Plain words where the Activity page shows them (the list and the rule moved, by name); the kind and keys under keys it leaves out.
    const movedName = (await versions()).find((v) => v.rule_key === order.at(-1) && v.status === "active")!.body.name;
    // The entry alone says what moved where: each moved rule's priority before and after (a key the page leaves out too).
    const moves = Object.fromEntries(r.body.data.changed.map((c) => [c.rule_key, { from: c.from, to: c.to }]));
    expect(Object.values(moves).every((m) => m.from !== m.to)).toBe(true);
    expect(audit.body.data[0]).toEqual(expect.objectContaining({ action: "pricing_rules.reorder", details: { rule_name: "Discounts", moved: movedName, rule_kind: "discount", rule_ids: wanted, moved_ids: [order.at(-1)], priority_by_rule_key: moves } }));
  });

  it("a reorder that names some of the rules (one list of discounts) leaves the others in their places", async () => {
    const { order, seen } = await discounts();
    const shown = order.filter((_, i) => i % 2 === 0);
    const wanted = shown.toReversed();
    const r = await reorder(A.admin.token, { kind: "discount", order: wanted, seen });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const after = (await discounts()).order;
    order.forEach((k, i) => {
      if (!shown.includes(k)) expect(after[i]).toBe(k);
    });
    expect(after.filter((k) => shown.includes(k))).toEqual(wanted);
  });

  it("is refused below Admin, as saving a rule is, and changes nothing", async () => {
    const { order, seen } = await discounts();
    const r = await reorder(A.manager.token, { kind: "discount", order: order.toReversed(), seen });
    expect(r.status).toBe(403);
    expect((await discounts()).order).toEqual(order);
  });

  it("is refused when the list changed since it was read (a stale order), and changes nothing", async () => {
    const { order, seen } = await discounts();
    const stale = { ...seen, [order[0]!]: seen[order[0]!]! - 1 };
    const r = await reorder(A.admin.token, { kind: "discount", order: order.toReversed(), seen: stale });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("version_conflict");
    // A rule added since (one the caller has not seen) is a change too.
    const { [order[0]!]: _gone, ...missing } = seen;
    expect((await reorder(A.admin.token, { kind: "discount", order: order.toReversed(), seen: missing })).status).toBe(409);
    expect((await discounts()).order).toEqual(order);
  });

  it("two people reordering at once: one is saved, the other is refused, and the list is exactly the saved one", async () => {
    const { order, seen } = await discounts();
    const [x, y] = await Promise.all([reorder(A.admin.token, { kind: "discount", order: order.toReversed(), seen }), reorder(A.admin.token, { kind: "discount", order: [order[1]!, order[0]!, ...order.slice(2)], seen })]);
    expect([x.status, y.status].sort()).toEqual([200, 409]);
    const after = await discounts();
    const won = x.status === 200 ? order.toReversed() : [order[1]!, order[0]!, ...order.slice(2)];
    expect(after.order).toEqual(won);
  });

  it("another merchant's Admin sending this merchant's rule keys and versions is refused, and this merchant's rules do not change", async () => {
    const B = await seedMerchant(db.sql, "Beta");
    await withTransaction(() => seedRulesForMerchant(B.merchantId, sgSeedRules(B)));
    const before = await versions();
    const { order, seen } = await discounts();
    expect(order).toContain("promo:last");
    // A's own list, word for word: B has other rules, so it is a stale list there.
    const asIs = await reorder(B.admin.token, { kind: "discount", order: order.toReversed(), seen });
    expect(asIs.status).toBe(409);
    // B's own versions, with a key only A has in the order: not one of B's rules.
    const bSeen = Object.fromEntries((await call<{ data: Version[] }>("GET", "/v1/pricing-rules", { token: B.admin.token })).body.data.filter((v) => v.body.kind === "discount").map((v) => [v.rule_key, v.version]));
    const named = await reorder(B.admin.token, { kind: "discount", order: ["promo:last", ...Object.keys(bSeen)], seen: bSeen });
    expect(named.status).toBe(400);
    expect(await versions()).toEqual(before);
  });

  it("refuses a rule of the other kind, or one named twice", async () => {
    const { order, seen } = await discounts();
    const fee = (await versions()).find((v) => v.body.kind === "fee")!.rule_key;
    expect((await reorder(A.admin.token, { kind: "discount", order: [fee, ...order], seen })).status).toBe(400);
    expect((await reorder(A.admin.token, { kind: "discount", order: [order[0], order[0]], seen })).status).toBe(400);
  });

  it("a scheduled version keeps its own changes and takes the new place with it", async () => {
    const future = new Date(Date.now() + 2 * 60 * 60 * 1000);
    const { order } = await discounts();
    const key = order.at(-1)!;
    const now = (await versions()).find((v) => v.rule_key === key && v.status === "active")!;
    const { priority: _p, ...rest } = now.body;
    const scheduled = await call<{ data: Version }>("POST", "/v1/pricing-rules", { token: A.admin.token, body: { rule_key: key, body: { ...rest, name: "Renamed later" }, effective_from: future.toISOString(), note: "rename" } });
    expect(scheduled.status, JSON.stringify(scheduled.body)).toBe(201);

    const fresh = await discounts();
    const wanted = [key, ...fresh.order.filter((k) => k !== key)];
    const r = await reorder(A.admin.token, { kind: "discount", order: wanted, seen: fresh.seen });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.events).toHaveLength(2);

    const later = await withTransaction(() => activeRules(A.merchantId, new Date(future.getTime() + 1000)));
    const laterDiscounts = sortRules(later.filter((x) => x.kind === "discount"));
    expect(laterDiscounts[0]).toMatchObject({ id: key, name: "Renamed later" });
    const list = (await versions()).filter((v) => v.rule_key === key);
    expect(list.find((v) => v.version === scheduled.body.data.version)!.status).toBe("superseded");
    expect(list.filter((v) => v.status === "scheduled")).toHaveLength(1);
    expect(list.find((v) => v.status === "scheduled")).toMatchObject({ effective_from: future.toISOString(), note: "rename", body: { name: "Renamed later" } });
  });
});

describe("a reorder and an order part paid", () => {
  type Adj = { rule_key: string; rule_version: number; frozen: boolean; total: number; manual_application_id: string | null; lines: { line_id: string; amount: number }[] };
  type Snap = { id: string; balance: number; totals: { total: number }; checks: { id: string; balance: number }[]; adjustments: Adj[]; lines: { id: string; amounts: { total: number } }[] };

  it("keeps the discount and the fee frozen at the first payment when their rules get new versions by a reorder", async () => {
    const C = await seedMerchant(db.sql, "Gamma");
    await withTransaction(() => seedRulesForMerchant(C.merchantId, sgSeedRules(C)));
    const t = C.admin.token;
    const must = async <T,>(method: string, path: string, body?: unknown): Promise<T> => {
      const r = await call<T>(method, path, { token: t, body });
      if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
      return r.body;
    };
    const [p1, p2, p3, menu, card] = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    for (const [id, price] of [[p1, 1600], [p2, 900], [p3, 500]] as const) await must("POST", "/v1/products", { id, name: `Item ${price}`, price });
    await must("POST", "/v1/menus", { id: menu, brand_id: C.brandId, name: "M", sections: [{ name: "All", items: [p1, p2, p3].map((product_id) => ({ product_id })) }] });
    await must("POST", "/v1/channel-links", { id: randomUUID(), channel: "pos", outlet_id: C.outletId, brand_id: C.brandId, menu_id: menu });
    await must("POST", "/v1/printers", { outlet_id: C.outletId, name: "K", ip: "10.0.0.1", is_default_kitchen: true });
    await must("POST", "/v1/tender-types", { id: card, name: "Card", is_terminal: true });
    // A packing fee per order: a fixed-per-order fee is frozen at the first payment, as an order-level discount is.
    await must("POST", "/v1/pricing-rules", { rule_key: "fee:packing", body: { kind: "fee", name: "Packing", calc: "fixed_per_order", value: { type: "fixed", amount: 200 }, scope: { type: "all" }, application: "auto", report_class: "service_charge", tax_class_id: C.taxClassIds.standard } });

    const orderId = randomUUID();
    await must("POST", "/v1/orders", { order_id: orderId, order_type: "takeaway", takeaway_ref: "T", outlet_id: C.outletId, brand_id: C.brandId });
    await must("POST", `/v1/orders/${orderId}/lines`, { lines: [p1, p2].map((product_id) => ({ line_id: randomUUID(), product_id, quantity: 1 })) });
    const off = randomUUID();
    await must("POST", `/v1/orders/${orderId}/adjustments`, { application_id: off, rule_key: SEED_RULE_IDS.amountOffBill, entered_value: 1000 });
    await must("POST", `/v1/orders/${orderId}/fire`, {});
    // Two bills, one item each: paying part of Bill 1 freezes pricing while Bill 2's item, which shares the frozen
    // discount and fee, is still unpaid and is re-priced from the frozen set.
    const one = (await must<{ data: Snap }>("POST", `/v1/orders/${orderId}/checks/allocate`, { moves: [], add_checks: 1 })).data;
    await must("POST", `/v1/orders/${orderId}/checks/allocate`, { moves: [{ line_id: one.lines[1]!.id, check_ids: [one.checks[1]!.id] }] });
    const before = (await must<{ data: Snap }>("GET", `/v1/orders/${orderId}`)).data;
    await must("POST", `/v1/checks/${before.checks[0]!.id}/payments`, { payment_id: randomUUID(), tender_type_id: card, amount: 500 });
    const paid = (await must<{ data: Snap }>("GET", `/v1/orders/${orderId}`)).data;
    const frozenOf = (s: Snap, key: string) => s.adjustments.find((a) => a.rule_key === key);
    for (const key of [SEED_RULE_IDS.amountOffBill, "fee:packing"]) expect(frozenOf(paid, key), key).toMatchObject({ frozen: true, rule_version: 1 });

    // Both rules move to the top of their lists: each gets version 2.
    const all = (await call<{ data: Version[] }>("GET", "/v1/pricing-rules", { token: t })).body.data;
    for (const kind of ["discount", "fee"] as const) {
      const key = kind === "fee" ? "fee:packing" : SEED_RULE_IDS.amountOffBill;
      const mine = all.filter((v) => v.body.kind === kind && !v.archived);
      const seen: Record<string, number> = {};
      for (const v of mine) seen[v.rule_key] = Math.max(seen[v.rule_key] ?? 0, v.version);
      const order = sortRules(Object.keys(seen).map((id) => ({ id, priority: mine.find((v) => v.rule_key === id && v.status === "active")!.body.priority })) ).map((r) => r.id);
      const r = await call<{ data: { changed: { rule_key: string }[] } }>("POST", "/v1/pricing-rules/order", { token: t, body: { kind, order: [key, ...order.filter((k) => k !== key)], seen } });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body.data.changed.map((c) => c.rule_key)).toContain(key);
    }

    // A line added re-prices the order with the new versions.
    const more = (await must<{ data: Snap }>("POST", `/v1/orders/${orderId}/lines`, { lines: [{ line_id: randomUUID(), product_id: p3, quantity: 1 }] })).data;
    for (const key of [SEED_RULE_IDS.amountOffBill, "fee:packing"]) {
      const was = frozenOf(paid, key)!;
      const now = frozenOf(more, key);
      expect(now, key).toMatchObject({ frozen: true, rule_version: 1, total: was.total, manual_application_id: was.manual_application_id });
      const byLine = (a: Adj) => a.lines.map((l) => `${l.line_id} ${l.amount}`).sort();
      expect(byLine(now!)).toEqual(byLine(was));
    }
    const added = more.lines.find((l) => !paid.lines.some((x) => x.id === l.id))!;
    expect(more.balance).toBe(paid.balance + added.amounts.total);
  });
});

describe("a reorder and a version falling due", () => {
  /** A merchant with the seed rules, and the newest discount moved to a version that starts in `ms`. */
  async function withDueSoon(name: string, ms: number) {
    const M = await seedMerchant(db.sql, name);
    await withTransaction(() => seedRulesForMerchant(M.merchantId, sgSeedRules(M)));
    const list = async () => (await call<{ data: Version[] }>("GET", "/v1/pricing-rules", { token: M.admin.token })).body.data;
    const all = await list();
    const discounts = all.filter((v) => v.body.kind === "discount");
    const order = sortRules(discounts.map((v) => ({ id: v.rule_key, priority: v.body.priority }))).map((r) => r.id);
    const key = order.at(-1)!;
    const { priority: _p, ...rest } = discounts.find((v) => v.rule_key === key)!.body;
    const at = new Date(Date.now() + ms);
    const r = await call<{ data: Version }>("POST", "/v1/pricing-rules", { token: M.admin.token, body: { rule_key: key, body: { ...rest, name: "Renamed" }, effective_from: at.toISOString() } });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const seen = Object.fromEntries(order.map((k) => [k, k === key ? 2 : 1]));
    return { M, key, at, order, seen, list };
  }
  const sleepUntil = async (t: Date) => {
    while (Date.now() <= t.getTime() + 5) await new Promise((r) => setTimeout(r, 20));
  };

  it("a version that falls due while a reorder runs does not make the reorder fail: one instant for every check", async () => {
    const { M, key, at, order, seen, list } = await withDueSoon("Delta", 400);
    await sleepUntil(at);
    // The reorder took its time just before the version was due; by the time it writes, the version is due.
    const now = new Date(at.getTime() - 1);
    await withTransaction(() => reorderRules(M.merchantId, { kind: "discount", order: [key, ...order.filter((k) => k !== key)], seen, created_by: null }, now));
    const mine = (await list()).filter((v) => v.rule_key === key);
    // The version in effect at `now` moved now; the one due at `at` was copied at its own time with the new place.
    expect(mine.find((v) => v.version === 3)).toMatchObject({ status: "active", effective_from: now.toISOString() });
    expect(mine.find((v) => v.version === 4)).toMatchObject({ effective_from: at.toISOString(), body: { name: "Renamed" } });
    expect(mine.find((v) => v.version === 2)!.status).toBe("superseded");
  });

  it("the worker waits for a reorder under the rules lock and never undoes it: one active version, at the new place", async () => {
    const { M, key, at, order, seen, list } = await withDueSoon("Epsilon", 300);
    await sleepUntil(at);
    let wrote!: () => void;
    let commit!: () => void;
    const written = new Promise<void>((r) => (wrote = r));
    const release = new Promise<void>((r) => (commit = r));
    // The reorder supersedes the due version and writes its own; it holds the lock until it commits.
    const reorder = withTransaction(async () => {
      await reorderRules(M.merchantId, { kind: "discount", order: [key, ...order.filter((k) => k !== key)], seen, created_by: null });
      wrote();
      await release;
    });
    await written;
    const worker = withTransaction(() => activateDueRules(new Date()));
    await new Promise((r) => setTimeout(r, 300));
    commit();
    await reorder;
    const activated = await worker;
    expect(activated.filter((r) => r.merchant_id === M.merchantId)).toEqual([]);
    const mine = (await list()).filter((v) => v.rule_key === key);
    expect(mine.filter((v) => v.status === "active").map((v) => v.version)).toEqual([3]);
    const priority = mine.find((v) => v.version === 3)!.body.priority;
    expect(Math.min(...(await list()).filter((v) => v.body.kind === "discount" && v.status === "active").map((v) => v.body.priority))).toBe(priority);
  });
});
