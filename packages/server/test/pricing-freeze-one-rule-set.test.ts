import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PricingRuleSchema, type PricingRule } from "@sail/shared";
import "../src/modules.js";
import { buildApp } from "../src/app.js";
import { api, freshDb, seedMerchant, type TestDb } from "./helpers.js";

/**
 * The first payment prices the order twice (once to freeze, once to mark the stored results frozen), both with the one
 * rule set it read: a rule saved between those two reads is in neither the frozen results nor the stored places, so it
 * must not price the payment either. The read is wrapped here so a rule turns up exactly then.
 */
const race = vi.hoisted(() => ({ armed: false, firstAt: null as number | null, extra: null as unknown }));
vi.mock("../src/services/pricing-rules.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/services/pricing-rules.js")>();
  return {
    ...real,
    activeRules: async (merchantId: string, at: Date): Promise<PricingRule[]> => {
      const rules = await real.activeRules(merchantId, at);
      if (!race.armed) return rules;
      if (race.firstAt === null) {
        race.firstAt = at.getTime();
        return rules;
      }
      if (at.getTime() !== race.firstAt) return rules;
      race.armed = false;
      return [...rules, race.extra as PricingRule];
    },
  };
});

let db: TestDb;
let call: ReturnType<typeof api>["call"];

beforeAll(async () => {
  db = await freshDb();
  call = api(buildApp()).call;
});
afterAll(async () => {
  await db.drop();
});

type Snap = { totals: { total: number }; checks: { id: string }[]; lines: { id: string }[]; adjustments: { rule_key: string }[] };

describe("the first payment", () => {
  it("prices both of its passes with the rule set it read: a rule saved in between prices nothing on it", async () => {
    const M = await seedMerchant(db.sql, "OneSet");
    const must = async <T,>(method: string, path: string, body?: unknown): Promise<T> => {
      const r = await call<T>(method, path, { token: M.admin.token, body });
      if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
      return r.body;
    };
    const [p1, p2, menu, card, orderId] = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    for (const [id, price] of [[p1, 2000], [p2, 10000]] as const) await must("POST", "/v1/products", { id, name: `Item ${price}`, price });
    await must("POST", "/v1/menus", { id: menu, brand_id: M.brandId, name: "M", sections: [{ name: "All", items: [p1, p2].map((product_id) => ({ product_id })) }] });
    await must("POST", "/v1/channel-links", { id: randomUUID(), channel: "pos", outlet_id: M.outletId, brand_id: M.brandId, menu_id: menu });
    await must("POST", "/v1/printers", { outlet_id: M.outletId, name: "K", ip: "10.0.0.1", is_default_kitchen: true });
    await must("POST", "/v1/tender-types", { id: card, name: "Card", is_terminal: true });
    await must("POST", "/v1/orders", { order_id: orderId, order_type: "takeaway", takeaway_ref: "T", outlet_id: M.outletId, brand_id: M.brandId });
    await must("POST", `/v1/orders/${orderId}/lines`, { lines: [p1, p2].map((product_id) => ({ line_id: randomUUID(), product_id, quantity: 1 })) });
    await must("POST", `/v1/orders/${orderId}/fire`, {});
    const one = (await must<{ data: Snap }>("POST", `/v1/orders/${orderId}/checks/allocate`, { moves: [], add_checks: 1 })).data;
    await must("POST", `/v1/orders/${orderId}/checks/allocate`, { moves: [{ line_id: one.lines[1]!.id, check_ids: [one.checks[1]!.id] }] });
    const before = (await must<{ data: Snap }>("GET", `/v1/orders/${orderId}`)).data;
    // No rules: $20 + $100, 9% tax.
    expect(before.totals.total).toBe(13080);

    race.extra = PricingRuleSchema.parse({ id: "promo:late", version: 1, kind: "discount", name: "Late", calc: "percent", value: { type: "fixed", amount: 5000 }, scope: { type: "all" }, application: "auto", report_class: "promo", priority: 50 });
    race.armed = true;
    await must("POST", `/v1/checks/${before.checks[0]!.id}/payments`, { payment_id: randomUUID(), tender_type_id: card, amount: 500 });
    expect(race.firstAt).not.toBeNull();
    race.armed = false;

    const [row] = await db.sql<{ total: number; a: unknown[] }[]>`select total::int as total, frozen_adjustments as a from orders where id = ${orderId}`;
    expect(row!.total).toBe(13080);
    const adjs = await db.sql<{ rule_key: string }[]>`select rule_key from order_adjustments where order_id = ${orderId}`;
    expect(adjs).toEqual([]);
  });
});
