import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sortRules } from "@sail/shared";
import "../src/modules.js";
import { buildApp, type App } from "../src/app.js";
import { withTransaction } from "../src/db/client.js";
import { activeRules, seedRulesForMerchant } from "../src/services/pricing-rules.js";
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

    const audit = await call<{ data: { action: string; details: { kind: string; changed: unknown[] } }[] }>("GET", "/v1/audit?action=pricing_rules.reorder", { token: A.admin.token });
    expect(audit.status).toBe(200);
    expect(audit.body.data[0]).toMatchObject({ action: "pricing_rules.reorder", details: { kind: "discount", changed: r.body.data.changed } });
  });

  it("a reorder of the rules a filter shows leaves the others in their places", async () => {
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
