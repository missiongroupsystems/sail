import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "../src/modules.js";
import { buildApp } from "../src/app.js";
import { api, freshDb, seedMerchant, type SeededMerchant, type TestDb } from "./helpers.js";

/**
 * Register fixes from the POS testers' rounds: a pre-bill at an outlet with no receipt printer still marks the bill as
 * asked; Remove customer takes the customer's name off the order and its kitchen tickets; a shift says who opened it,
 * so the POS can tell a Cashier up front that someone else's shift needs a Manager.
 */

let db: TestDb;
let A: SeededMerchant;
let call: ReturnType<typeof api>["call"];
const ids = { laksa: randomUUID(), menu: randomUUID(), link: randomUUID() };

type Snap = { id: string; version: number; customer_id: string | null; customer_ref: { name?: string } | null; bill_requested_at: string | null };
type Body = { data: Snap };

beforeAll(async () => {
  db = await freshDb();
  call = api(buildApp()).call;
  A = await seedMerchant(db.sql, "POS Register");
  const t = A.admin.token;
  await call("POST", "/v1/products", { token: t, body: { id: ids.laksa, name: "Laksa", price: 1600 } });
  await call("POST", "/v1/menus", { token: t, body: { id: ids.menu, brand_id: A.brandId, name: "M", sections: [{ name: "All", items: [{ product_id: ids.laksa }] }] } });
  await call("POST", "/v1/channel-links", { token: t, body: { id: ids.link, channel: "pos", outlet_id: A.outletId, brand_id: A.brandId, menu_id: ids.menu } });
  expect((await call("POST", "/v1/display-destinations", { token: t, body: { outlet_id: A.outletId, name: "Kitchen", is_default: true } })).status).toBe(201);
});
afterAll(async () => {
  await db.drop();
});

async function sentTakeaway(ref?: string): Promise<string> {
  const t = A.admin.token;
  const o = await call<Body>("POST", "/v1/orders", { token: t, body: { order_id: randomUUID(), order_type: "takeaway", outlet_id: A.outletId, brand_id: A.brandId, ...(ref ? { takeaway_ref: ref } : {}) } });
  expect(o.status, JSON.stringify(o.body)).toBe(201);
  const id = o.body.data.id;
  expect((await call("POST", `/v1/orders/${id}/lines`, { token: t, body: { lines: [{ line_id: randomUUID(), product_id: ids.laksa, quantity: 1 }] } })).status).toBe(200);
  expect((await call("POST", `/v1/orders/${id}/fire`, { token: t, body: {} })).status).toBe(200);
  return id;
}

describe("pre-bill with no receipt printer", () => {
  it("marks the bill as asked and makes no print job", async () => {
    const id = await sentTakeaway();
    const res = await call<{ data: Snap; jobs: unknown[] }>("POST", `/v1/orders/${id}/prebill`, { token: A.server.token, body: {} });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.jobs).toEqual([]);
    expect(res.body.data.bill_requested_at).not.toBeNull();
  });
});

describe("Remove customer", () => {
  it("takes the customer's name off the order and its kitchen tickets", async () => {
    const id = await sentTakeaway("Walk-in");
    const cust = await call<{ data: { id: string } }>("PUT", "/v1/customers", { token: A.manager.token, body: { name: "Gina Guest", mobile: "+6500001234" } });
    expect(cust.status, JSON.stringify(cust.body)).toBeLessThan(300);
    const attached = await call<Body>("POST", `/v1/orders/${id}/customer`, { token: A.cashier.token, body: { customer_id: cust.body.data.id } });
    expect(attached.status, JSON.stringify(attached.body)).toBe(200);
    expect(attached.body.data.customer_ref?.name).toBe("Gina Guest");
    const detached = await call<Body>("DELETE", `/v1/orders/${id}/customer`, { token: A.cashier.token, body: {} });
    expect(detached.status, JSON.stringify(detached.body)).toBe(200);
    expect(detached.body.data.customer_id).toBeNull();
    expect(detached.body.data.customer_ref?.name ?? null).toBeNull();
    const tickets = await call<{ data: { order_id: string; customer_name: string | null }[] }>("GET", `/v1/outlets/${A.outletId}/kitchen-tickets`, { token: A.admin.token });
    const mine = tickets.body.data.filter((x) => x.order_id === id);
    expect(mine.length).toBeGreaterThan(0);
    for (const ticket of mine) expect(ticket.customer_name ?? null).toBeNull();
  });
});

describe("shifts", () => {
  it("name the opener's id, so a station can tell whose shift it is", async () => {
    const open = await call<{ data: { id: string; opened_by_id: string | null } }>("POST", "/v1/shifts", { token: A.manager.token, body: { outlet_id: A.outletId, float_cents: 10000 } });
    expect(open.status, JSON.stringify(open.body)).toBe(201);
    expect(open.body.data.opened_by_id).toBe(A.manager.id);
    const list = await call<{ data: { id: string; opened_by_id: string | null }[] }>("GET", `/v1/outlets/${A.outletId}/shifts?status=open`, { token: A.cashier.token });
    expect(list.body.data.find((s) => s.id === open.body.data.id)?.opened_by_id).toBe(A.manager.id);
  });
});
