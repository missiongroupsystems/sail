import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { OPERATIONS } from "@sail/shared";
import "../src/modules.js";
import { buildApp, type App } from "../src/app.js";
import { withTransaction } from "../src/db/client.js";
import { PAID_SHOWN_MS } from "../src/services/customer-screen.js";
import { seedRulesForMerchant } from "../src/services/pricing-rules.js";
import { startListener, stopListener } from "../src/sse/listener.js";
import { api, freshDb, readSse, seedMerchant, sgSeedRules, type SeededMerchant, type TestDb } from "./helpers.js";

/**
 * Customer display: a station that faces the customer and shows the order open on one POS station. The POS says what it
 * has open; the display reads it in the customer's terms, with the register's own amounts, and its token reaches nothing
 * else of the outlet.
 */

let db: TestDb;
let app: App;
let call: ReturnType<typeof api>["call"];
let A: SeededMerchant;
let B: SeededMerchant;
const KEYS = ["toast", "eggs", "milk", "noMilk", "group", "menu", "link", "link2", "cash", "qr", "pos", "pos2", "posOutlet2", "screen", "reason", "area", "table", "bPos", "bCash"] as const;
const ids = Object.fromEntries(KEYS.map((k) => [k, randomUUID()])) as Record<(typeof KEYS)[number], string>;
const tokens: Record<"pos" | "pos2" | "posOutlet2" | "screen" | "cashier" | "cashier2" | "guest", string> = {} as never;
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

type Screen = {
  state: "waiting" | "order" | "pay" | "paid";
  order: { id: string; order_no: string; bill_label: string | null; item_count: number; lines: { id: string; name: string; quantity: number; share: string | null; modifiers: { name: string; price: number }[]; amount: number }[]; subtotal: number; adjustments: { name: string; amount: number }[]; taxes: { name: string; amount: number }[]; total: number; due: number } | null;
  payment: { tender_type_id: string; tender: string } | null;
  paid: { payments: { tender: string; amount: number }[]; change: number } | null;
};
type Order = { id: string; order_no: string; totals: { subtotal: number; total: number }; lines: { id: string }[]; checks: { id: string; label: string; balance: number; totals: { subtotal: number; total: number } }[] };

const must = async <T = unknown>(method: string, path: string, token: string, body?: unknown) => {
  const r = await call<T>(method, path, { token, body });
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const pair = async (stationId: string, adminToken: string) => {
  const code = await must<{ data: { code: string } }>("POST", `/v1/stations/${stationId}/pairing-code`, adminToken, {});
  return (await call<{ data: { station_token: string } }>("POST", "/v1/stations/pair", { body: { code: code.data.code, device_label: "Counter screen" }, idempotencyKey: null })).body.data.station_token;
};
const show = (token: string, orderId: string | null, more: { check_id?: string; tender_type_id?: string } = {}) => call<{ data: { displays: number }; code?: string }>("POST", "/v1/customer-screen", { token, body: { order_id: orderId, ...more } });
/** What the POS says every half minute while the same order stays open on it. */
const still = (token: string, orderId: string) => call("POST", "/v1/customer-screen", { token, body: { order_id: orderId, still: true } });
const screen = async (token = tokens.screen) => (await must<{ data: Screen }>("GET", "/v1/customer-screen", token)).data;
const orderOf = async (id: string) => (await must<{ data: Order }>("GET", `/v1/orders/${id}`, tokens.cashier)).data;
const openOrder = async (token = tokens.cashier, opened: Record<string, unknown> = { order_type: "takeaway" }) => (await must<{ data: Order }>("POST", "/v1/orders", token, { order_id: randomUUID(), ...opened })).data;
const addLine = async (orderId: string, line: Record<string, unknown>) => {
  const line_id = randomUUID();
  await must("POST", `/v1/orders/${orderId}/lines`, tokens.cashier, { lines: [{ line_id, quantity: 1, ...line }] });
  return line_id;
};
const pay = async (orderId: string, tender: string, extra: Record<string, unknown> = {}) => {
  const [bill] = (await orderOf(orderId)).checks;
  return must("POST", `/v1/checks/${bill!.id}/payments`, tokens.cashier, { payment_id: randomUUID(), tender_type_id: tender, amount: bill!.balance, ...extra });
};

beforeAll(async () => {
  db = await freshDb();
  app = buildApp();
  call = api(app).call;
  A = await seedMerchant(db.sql, "Alpha");
  B = await seedMerchant(db.sql, "Bravo");
  await withTransaction(() => seedRulesForMerchant(A.merchantId, sgSeedRules(A)));
  const t = A.admin.token;
  await must("PATCH", "/v1/merchant/settings", t, { cash_rounding_increment: 5 });
  await must("POST", "/v1/products", t, { id: ids.noMilk, name: "Oat milk", price: 70 });
  await must("POST", "/v1/modifier-groups", t, { id: ids.group, name: "Milk", min_select: 0, max_select: 1, options: [{ product_id: ids.noMilk }] });
  await must("POST", "/v1/products", t, { id: ids.toast, name: "Kaya toast", price: 330 });
  await must("POST", "/v1/products", t, { id: ids.eggs, name: "Soft-boiled eggs", price: 260 });
  await must("POST", "/v1/products", t, { id: ids.milk, name: "Flat white", price: 551, modifier_group_ids: [ids.group] });
  await must("POST", "/v1/menus", t, { id: ids.menu, brand_id: A.brandId, name: "M", sections: [{ name: "Toast", items: [{ product_id: ids.toast }, { product_id: ids.eggs }] }, { name: "Coffee", items: [{ product_id: ids.milk }] }, { name: "Nothing yet", items: [] }] });
  await must("POST", "/v1/channel-links", t, { id: ids.link, channel: "pos", outlet_id: A.outletId, brand_id: A.brandId, menu_id: ids.menu });
  await must("POST", "/v1/channel-links", t, { id: ids.link2, channel: "pos", outlet_id: A.outlet2Id, brand_id: A.brandId, menu_id: ids.menu });
  await must("POST", "/v1/areas", t, { id: ids.area, outlet_id: A.outletId, name: "Main" });
  await must("POST", "/v1/tables", t, { id: ids.table, outlet_id: A.outletId, area_id: ids.area, name: "12" });
  await must("POST", "/v1/void-reasons", t, { id: ids.reason, name: "Mistake" });
  await must("POST", "/v1/tender-types", t, { id: ids.cash, name: "Cash", is_cash: true });
  await must("POST", "/v1/tender-types", t, { id: ids.qr, name: "Bank QR" });
  await must("POST", "/v1/tender-types", B.admin.token, { id: ids.bCash, name: "Cash", is_cash: true });
  await must("POST", "/v1/stations", t, { id: ids.pos, outlet_id: A.outletId, name: "Counter 1" });
  await must("POST", "/v1/stations", t, { id: ids.pos2, outlet_id: A.outletId, name: "Counter 2" });
  await must("POST", "/v1/stations", t, { id: ids.posOutlet2, outlet_id: A.outlet2Id, name: "Other counter" });
  await must("POST", "/v1/stations", B.admin.token, { id: ids.bPos, outlet_id: B.outletId, name: "B counter" });
  await must("POST", "/v1/stations", t, { id: ids.screen, outlet_id: A.outletId, name: "Counter 1 screen", kind: "customer", shows_station_id: ids.pos, waiting_channel_link_id: ids.link, payment_tender_type_id: ids.qr, payment_image_url: PNG });
  tokens.pos = await pair(ids.pos, t);
  tokens.pos2 = await pair(ids.pos2, t);
  tokens.posOutlet2 = await pair(ids.posOutlet2, t);
  tokens.screen = await pair(ids.screen, t);
  const signIn = async (token: string, pin: string) => (await call<{ data: { session_token: string } }>("POST", "/v1/stations/sessions", { token, body: { pin } })).body.data.session_token;
  tokens.cashier = await signIn(tokens.pos, "222222");
  tokens.cashier2 = await signIn(tokens.pos2, "222222");
  await must("POST", "/v1/channel-links", t, { channel: "scan_to_order", outlet_id: A.outletId, brand_id: A.brandId, menu_id: ids.menu, hold_orders: true });
  await startListener();
});
afterAll(async () => {
  await stopListener();
  await db.drop();
});

describe("setting up a customer display", () => {
  const create = (body: Record<string, unknown>) => call<{ code: string; message: string; details?: { field?: string }; data: Record<string, unknown> }>("POST", "/v1/stations", { token: A.admin.token, body: { outlet_id: A.outletId, name: "Screen", kind: "customer", ...body } });

  it("shows a live POS station of its own outlet, and nothing else", async () => {
    for (const shows_station_id of [ids.posOutlet2, ids.screen]) {
      const r = await create({ shows_station_id });
      expect(r.status).toBe(400);
      expect(r.body.details?.field).toBe("shows_station_id");
    }
    // Another merchant's station fails as an unknown one does.
    for (const shows_station_id of [ids.bPos, randomUUID()]) expect((await create({ shows_station_id })).status).toBeGreaterThanOrEqual(400);
    expect((await create({ waiting_channel_link_id: ids.link2 })).body.details?.field).toBe("waiting_channel_link_id");
    expect((await create({ payment_tender_type_id: ids.bCash })).status).toBeGreaterThanOrEqual(400);
  });

  it("refuses a payment image without its payment method, or one that is no image", async () => {
    expect((await create({ payment_image_url: PNG })).body.details?.field).toBe("payment_tender_type_id");
    expect((await create({ payment_tender_type_id: ids.qr, payment_image_url: "javascript:alert(1)" })).body.details?.field).toBe("payment_image_url");
  });

  it("keeps these settings to customer displays", async () => {
    const r = await create({ kind: "pos", shows_station_id: ids.pos });
    expect(r.status).toBe(400);
    expect(r.body.message).toContain("Only a customer display");
  });

  it("gives the payment image to the back office only, and never writes its bytes to the log", async () => {
    type List = { data: { id: string; payment_image_url: string | null; has_payment_image: boolean }[] };
    const mine = (l: List) => l.data.find((s) => s.id === ids.screen)!;
    expect(mine(await must<List>("GET", `/v1/outlets/${A.outletId}/stations`, A.admin.token))).toMatchObject({ payment_image_url: PNG, has_payment_image: true });
    expect(mine(await must<List>("GET", `/v1/outlets/${A.outletId}/stations`, tokens.cashier))).toMatchObject({ payment_image_url: null, has_payment_image: true });
    await must("PATCH", `/v1/stations/${ids.screen}`, A.admin.token, { payment_image_url: PNG });
    const [log] = await db.sql<{ n: number }[]>`select (select count(*) from events where payload::text like '%base64%')::int + (select count(*) from audit_log where details::text like '%base64%')::int as n`;
    expect(log!.n).toBe(0);
  });

  it("records which payment image was set, so one swapped for another shows in Activity", async () => {
    type Logged = { payment_image?: string; payment_image_fingerprint?: string };
    const OTHER = PNG.replace("mNk", "mNg");
    const st = await create({ payment_tender_type_id: ids.qr, payment_image_url: PNG });
    const id = st.body.data["id"] as string;
    const events = async (stationId: string) => (await db.sql<{ payload: Logged }[]>`select payload from events where aggregate_id = ${stationId} order by seq`).map((e) => e.payload);
    const audits = async () => (await db.sql<{ details: Logged }[]>`select details from audit_log where target_id = ${id} order by occurred_at, id`).map((e) => e.details);
    for (const payment_image_url of [PNG, OTHER, null]) await must("PATCH", `/v1/stations/${id}`, A.admin.token, { payment_image_url });
    for (const logged of [await events(id), await audits()]) {
      expect(logged.map((l) => l.payment_image)).toEqual(["set", "set", "set", "removed"]);
      const [created, same, swapped, removed] = logged.map((l) => l.payment_image_fingerprint);
      expect(created).toMatch(/^[0-9a-f]{16}$/);
      expect(same).toBe(created);
      expect(swapped).toMatch(/^[0-9a-f]{16}$/);
      expect(swapped).not.toBe(created);
      expect(removed).toBeUndefined();
    }
    // A station made without one says nothing of an image.
    expect((await events(ids.pos))[0]).not.toHaveProperty("payment_image");
    await must("PATCH", `/v1/stations/${id}`, A.admin.token, { archived: true });
  });

  it("a code for a customer display does not pair a POS, and says where it goes", async () => {
    const st = await create({});
    const code = await must<{ data: { code: string } }>("POST", `/v1/stations/${st.body.data["id"] as string}/pairing-code`, A.admin.token, {});
    const r = await call<{ message: string; remedy: string }>("POST", "/v1/stations/pair", { body: { code: code.data.code, device_label: "iPad", kind: "pos" }, idempotencyKey: null });
    expect(r.status).toBe(400);
    expect(r.body).toMatchObject({ message: "This code is for a customer display station", remedy: "Open /customer on the screen and enter the code there." });
    await must("PATCH", `/v1/stations/${st.body.data["id"] as string}`, A.admin.token, { archived: true });
  });
});

describe("what the screen's token may reach", () => {
  it("only what is marked for a customer display", async () => {
    expect(Object.values(OPERATIONS).filter((o) => o.customerDisplay).map((o) => o.op).sort()).toEqual(["auth.me", "customer_screen.get", "customer_screen.settings", "customer_screen.stream", "stations.unpair"]);
    const refused = [
      ["GET", `/v1/outlets/${A.outletId}/events?after=0`],
      ["GET", `/v1/outlets/${A.outletId}/stream`],
      ["GET", `/v1/outlets/${A.outletId}/stations`],
      ["GET", `/v1/outlets/${A.outletId}/kitchen-tickets`],
      ["GET", "/v1/merchant"],
      ["POST", "/v1/stations/sessions", { pin: "222222" }],
      ["POST", "/v1/customer-screen", { order_id: null }],
    ] as const;
    for (const [method, path, body] of refused) {
      const r = await call<{ code: string }>(method, path, { token: tokens.screen, body });
      expect([path, r.status, r.body.code]).toEqual([path, 403, "permission_denied"]);
    }
  });

  it("and nobody else reads the screen", async () => {
    for (const token of [tokens.pos, tokens.cashier, A.admin.token]) {
      for (const path of ["/v1/customer-screen", "/v1/customer-screen/settings", "/v1/customer-screen/stream"]) expect((await call("GET", path, { token })).status).toBe(403);
    }
  });
});

describe("the order on the screen", () => {
  let orderId: string;
  beforeEach(async () => {
    orderId = (await openOrder()).id;
    await show(tokens.cashier, orderId);
  });

  it("waits until something is keyed in, then follows the order with the register's amounts", async () => {
    expect(await screen()).toEqual({ state: "waiting", order: null, payment: null, paid: null });
    const toast = await addLine(orderId, { product_id: ids.toast, quantity: 2, notes: "for Mdm Tan" });
    const white = await addLine(orderId, { product_id: ids.milk, quantity: 2, modifiers: [{ product_id: ids.noMilk, group_id: ids.group, quantity: 1 }] });
    const s = await screen();
    const o = await orderOf(orderId);
    expect(s.state).toBe("order");
    expect(s.order).toMatchObject({ order_no: o.order_no, bill_label: null, item_count: 4, subtotal: o.totals.subtotal, total: o.totals.total, due: o.totals.total });
    expect(s.order!.lines).toEqual([
      { id: toast, name: "Kaya toast", quantity: 2, share: null, modifiers: [], amount: 660 },
      { id: white, name: "Flat white", quantity: 2, share: null, modifiers: [{ name: "Oat milk", price: 70 }], amount: 1242 },
    ]);
    // The customer's figures add up as printed: items, then each fee and tax the rules put on.
    expect(s.order!.subtotal + s.order!.adjustments.reduce((n, a) => n + a.amount, 0) + s.order!.taxes.reduce((n, a) => n + a.amount, 0)).toBe(s.order!.total);
    expect(JSON.stringify(s)).not.toContain("Tan");
    expect(JSON.stringify(s)).not.toContain("Manager");
  });

  it("drops a removed item, and waits again when the order is empty, cancelled or left", async () => {
    const line = await addLine(orderId, { product_id: ids.toast });
    const other = await addLine(orderId, { product_id: ids.eggs });
    await must("POST", `/v1/orders/${orderId}/lines/${line}/void`, tokens.cashier, {});
    expect((await screen()).order!.lines.map((l) => l.id)).toEqual([other]);
    await show(tokens.cashier, null);
    expect((await screen()).state).toBe("waiting");
    await show(tokens.cashier, orderId);
    expect((await screen()).state).toBe("order");
    await must("POST", `/v1/orders/${orderId}/cancel`, tokens.cashier, { reason: "Changed their mind" });
    expect((await screen()).state).toBe("waiting");
  });

  it("on Pay it names the payment method, rounds what is due for cash, then shows the payment and the change", async () => {
    await addLine(orderId, { product_id: ids.milk });
    await must("POST", `/v1/orders/${orderId}/fire`, tokens.cashier, {});
    const bill = (await orderOf(orderId)).checks[0]!;
    await show(tokens.cashier, orderId, { check_id: bill.id });
    expect(await screen()).toMatchObject({ state: "pay", payment: null, order: { due: bill.balance } });
    await show(tokens.cashier, orderId, { check_id: bill.id, tender_type_id: ids.qr });
    expect(await screen()).toMatchObject({ state: "pay", payment: { tender_type_id: ids.qr, tender: "Bank QR" }, order: { due: bill.balance } });
    await show(tokens.cashier, orderId, { check_id: bill.id, tender_type_id: ids.cash });
    const due = (await screen()).order!.due;
    expect(due % 5).toBe(0);
    expect(Math.abs(due - bill.balance)).toBeLessThan(5);
    await must("POST", "/v1/shifts", tokens.cashier, { float_cents: 0 });
    await pay(orderId, ids.cash, { tendered: 2000 });
    expect(await screen()).toMatchObject({ state: "paid", payment: null, order: { due: 0, total: bill.balance }, paid: { payments: [{ tender: "Cash", amount: due }], change: 2000 - due } });
  });

  it("does not show an order paid a while ago to the next customer", async () => {
    await addLine(orderId, { product_id: ids.toast });
    await must("POST", `/v1/orders/${orderId}/fire`, tokens.cashier, {});
    await pay(orderId, ids.qr);
    await show(tokens.cashier, orderId);
    expect((await screen()).state).toBe("paid");
    await db.sql`update orders set completed_at = completed_at - make_interval(secs => ${PAID_SHOWN_MS / 1000 + 1}) where id = ${orderId}`;
    expect((await screen()).state).toBe("waiting");
  });

  it("does not show an order refunded since as paid, with its bill open on the POS or not", async () => {
    await addLine(orderId, { product_id: ids.toast });
    await pay(orderId, ids.qr);
    const check_id = (await orderOf(orderId)).checks[0]!.id;
    await must("POST", `/v1/checks/${check_id}/refunds`, A.admin.token, { refund_id: randomUUID(), request: { kind: "full" }, reason: "Guest complaint", print: false });
    await show(tokens.cashier, orderId, { check_id });
    expect((await screen()).state).toBe("waiting");
    await show(tokens.cashier, orderId);
    expect((await screen()).state).toBe("waiting");
  });

  it("shows only its own bill of a split order", async () => {
    await addLine(orderId, { product_id: ids.toast, quantity: 2 });
    await must("POST", `/v1/orders/${orderId}/checks/split-even`, tokens.cashier, { n: 2 });
    const bill = (await orderOf(orderId)).checks[1]!;
    await show(tokens.cashier, orderId, { check_id: bill.id });
    const s = await screen();
    expect(s.order).toMatchObject({ bill_label: bill.label, subtotal: bill.totals.subtotal, total: bill.totals.total, due: bill.balance });
    expect(s.order!.lines).toMatchObject([{ share: "1/2", amount: 330 }]);
    expect(s.order!.subtotal + s.order!.adjustments.reduce((n, a) => n + a.amount, 0) + s.order!.taxes.reduce((n, a) => n + a.amount, 0)).toBe(s.order!.total);
  });

  it("still shows an order with a bill left to pay when another of its bills was refunded", async () => {
    await addLine(orderId, { product_id: ids.toast });
    await addLine(orderId, { product_id: ids.eggs });
    await must("POST", `/v1/orders/${orderId}/checks/split-even`, tokens.cashier, { n: 2 });
    const [first] = (await orderOf(orderId)).checks;
    await pay(orderId, ids.qr);
    await must("POST", `/v1/checks/${first!.id}/refunds`, A.admin.token, { refund_id: randomUUID(), request: { kind: "full" }, reason: "Guest complaint", print: false });
    await show(tokens.cashier, orderId);
    expect((await screen()).state).toBe("order");
  });

  it("leaves out a QR round staff have not taken", async () => {
    const table = (await openOrder(tokens.cashier, { order_type: "dine_in", table_id: ids.table, pax: 2 })).id;
    await addLine(table, { product_id: ids.toast });
    const qr = await must<{ data: { url: string } }>("POST", `/v1/tables/${ids.table}/qr/rotate`, A.admin.token, {});
    const guest = (await call<{ data: { guest_token: string } }>("POST", "/v1/guest/sessions", { body: { token: qr.data.url.split("/t/")[1], device_id: "device-cfd-0001" }, idempotencyKey: null })).body.data.guest_token;
    await must("POST", "/v1/guest/rounds", guest, { round_id: randomUUID(), lines: [{ line_id: randomUUID(), product_id: ids.eggs, quantity: 1 }] });
    await show(tokens.cashier, table);
    expect((await screen()).order!.lines.map((l) => l.name)).toEqual(["Kaya toast"]);
  });
});

describe("what the POS may put on the screen", () => {
  it("only its own outlet's order, and only a bill of that order", async () => {
    const mine = await openOrder();
    const other = await openOrder();
    expect((await show(tokens.cashier, randomUUID())).status).toBe(404);
    await addLine(other.id, { product_id: ids.toast });
    const bill = (await orderOf(other.id)).checks[0]!;
    expect((await show(tokens.cashier, mine.id, { check_id: bill.id })).status).toBe(404);
    expect((await show(tokens.cashier, null, { check_id: bill.id })).status).toBe(404);
    expect((await show(tokens.cashier, mine.id, { tender_type_id: ids.bCash })).status).toBe(404);
  });

  it("a locked station can clear the screen, not fill it", async () => {
    const o = await openOrder();
    await addLine(o.id, { product_id: ids.toast });
    await show(tokens.cashier, o.id);
    expect((await show(tokens.pos, o.id)).status).toBe(403);
    expect((await show(tokens.pos, null)).status).toBe(200);
    expect((await screen()).state).toBe("waiting");
  });

  it("an order closed while no display showed the station does not come back when one is linked again", async () => {
    const o = await openOrder();
    await addLine(o.id, { product_id: ids.toast });
    await show(tokens.cashier, o.id);
    expect((await screen()).state).toBe("order");
    await must("PATCH", `/v1/stations/${ids.screen}`, A.admin.token, { shows_station_id: ids.pos2 });
    await show(tokens.cashier, null);
    await must("PATCH", `/v1/stations/${ids.screen}`, A.admin.token, { shows_station_id: ids.pos });
    expect((await screen()).state).toBe("waiting");
  });

  it("an order the POS has stopped speaking for leaves the screen after two minutes; a POS still on it keeps it there", async () => {
    const o = await openOrder();
    await addLine(o.id, { product_id: ids.toast });
    await show(tokens.cashier, o.id);
    const later = (seconds: number) => db.sql`update customer_screens set updated_at = updated_at - make_interval(secs => ${seconds}) where station_id = ${ids.pos}`;
    await later(110);
    expect((await screen()).state).toBe("order");
    await still(tokens.cashier, o.id);
    await later(110);
    expect((await screen()).state).toBe("order");
    await later(11);
    expect((await screen()).state).toBe("waiting");
  });

  it("a POS saying its order is still open does not take the screen from what was opened since", async () => {
    const [first, second] = [await openOrder(), await openOrder()];
    for (const o of [first, second]) await addLine(o.id, { product_id: ids.toast });
    await show(tokens.cashier, first.id);
    await show(tokens.cashier, second.id); // another tab of the same station
    expect((await still(tokens.cashier, first.id)).status).toBe(200);
    expect((await screen()).order?.id).toBe(second.id);
    await show(tokens.cashier, null);
    await still(tokens.cashier, first.id);
    expect((await screen()).state).toBe("waiting");
  });

  it("needs no Idempotency-Key and leaves no record: it is said again and again", async () => {
    const o = await openOrder();
    const keys = async () => (await db.sql<{ n: number }[]>`select count(*)::int as n from idempotency_keys`)[0]!.n;
    const before = await keys();
    expect((await call("POST", "/v1/customer-screen", { token: tokens.cashier, body: { order_id: o.id }, idempotencyKey: null })).status).toBe(200);
    expect(await keys()).toBe(before);
  });

  it("does not keep a PIN session signed in: no one need be at the POS for it to be said", async () => {
    const o = await openOrder();
    const seen = async () => (await db.sql<{ t: Date }[]>`select max(last_seen_at) as t from staff_sessions where station_id = ${ids.pos} and ended_at is null`)[0]!.t.getTime();
    await db.sql`update staff_sessions set last_seen_at = now() - interval '10 minutes' where station_id = ${ids.pos}`;
    const before = await seen();
    expect((await show(tokens.cashier, o.id)).status).toBe(200);
    expect((await still(tokens.cashier, o.id)).status).toBe(200);
    expect(await seen()).toBe(before);
  });

  it("a POS paired to another device starts with nothing on the screen", async () => {
    await must("PATCH", `/v1/stations/${ids.screen}`, A.admin.token, { shows_station_id: ids.pos2 });
    try {
      const o = await openOrder(tokens.cashier2);
      await addLine(o.id, { product_id: ids.toast });
      await show(tokens.cashier2, o.id);
      expect((await screen()).state).toBe("order");
      tokens.pos2 = await pair(ids.pos2, A.admin.token);
      expect((await screen()).state).toBe("waiting");
      tokens.cashier2 = (await call<{ data: { session_token: string } }>("POST", "/v1/stations/sessions", { token: tokens.pos2, body: { pin: "222222" } })).body.data.session_token;
    } finally {
      await must("PATCH", `/v1/stations/${ids.screen}`, A.admin.token, { shows_station_id: ids.pos });
    }
  });

  it("a cashier held to the lowest risk ceiling moves the screen without asking a manager", async () => {
    const o = await openOrder();
    await addLine(o.id, { product_id: ids.toast });
    const proposals = async () => (await db.sql<{ n: number }[]>`select count(*)::int as n from proposals`)[0]!.n;
    const before = await proposals();
    await db.sql`update staff set risk_ceiling = 'T0' where merchant_id = ${A.merchantId}`;
    try {
      expect((await show(tokens.cashier, o.id)).status).toBe(200);
      expect((await screen()).order?.id).toBe(o.id);
      expect(await proposals()).toBe(before);
    } finally {
      await db.sql`update staff set risk_ceiling = null where merchant_id = ${A.merchantId}`;
    }
  });

  it("keeps nothing for a station no display shows", async () => {
    const o = await openOrder(tokens.cashier2);
    const r = await show(tokens.cashier2, o.id);
    expect(r.body.data.displays).toBe(0);
    expect((await db.sql`select 1 from customer_screens where station_id = ${ids.pos2}`).length).toBe(0);
    // Someone in the back office has no station, so no screen.
    expect((await show(A.admin.token, null)).status).toBe(400);
  });
});

describe("between customers", () => {
  it("has the brand, the menu on sale with its prices, and the payment image", async () => {
    type Settings = { outlet_name: string; brand: { name: string }; shows_station: boolean; menu: { name: string; items: { name: string; price: number | null; sold_out: boolean }[] }[]; payment_image: { tender_type_id: string; image_url: string } | null };
    const s = (await must<{ data: Settings }>("GET", "/v1/customer-screen/settings", tokens.screen)).data;
    expect(s).toMatchObject({ outlet_name: "Alpha Outlet 1", brand: { name: "Alpha Brand" }, shows_station: true, payment_image: { tender_type_id: ids.qr, image_url: PNG }, locale: { currency: "SGD", currency_exponent: 2, timezone: "Asia/Singapore" } });
    expect(s.menu.map((m) => [m.name, m.items.map((i) => [i.name, i.price])])).toEqual([
      ["Toast", [["Kaya toast", 330], ["Soft-boiled eggs", 260]]],
      ["Coffee", [["Flat white", 551]]],
    ]);
  });
});

describe("live updates", () => {
  const open = async (ac: AbortController) => app.request("/v1/customer-screen/stream", { headers: { authorization: `Bearer ${tokens.screen}` }, signal: ac.signal });
  const settle = () => new Promise((r) => setTimeout(r, 300));

  it("signals the order it shows and nothing of the outlet's others", async () => {
    const shown = await openOrder();
    const other = await openOrder(tokens.cashier2);
    await show(tokens.cashier, shown.id);
    await settle();
    const ac = new AbortController();
    const reading = readSse(await open(ac), 5, 4000);
    await settle();
    await addLine(other.id, { product_id: ids.toast }); // not on this screen
    await addLine(shown.id, { product_id: ids.toast }); // the order open when the stream started
    await settle();
    await show(tokens.cashier, null); // left
    await settle();
    await addLine(shown.id, { product_id: ids.toast }); // no longer on this screen
    await show(tokens.cashier, null); // said again: no change
    await show(tokens.cashier, other.id); // the POS opens the other
    const got = await reading;
    ac.abort();
    // The item added and the order priced again, then the two changes of screen.
    expect(got.map((e) => [e.event, (e.data as { aggregate_id?: string }).aggregate_id])).toEqual([["hello", undefined], ["change", shown.id], ["change", shown.id], ["change", undefined], ["change", undefined]]);
  });

  it("signals a change to many prices at once, as it does one", async () => {
    const ac = new AbortController();
    const reading = readSse(await open(ac), 2, 3000);
    await settle();
    await must("POST", "/v1/products/bulk-price", A.admin.token, { changes: [{ product_id: ids.eggs, price: 280 }] });
    const got = await reading;
    ac.abort();
    expect(got.map((e) => [e.event, (e.data as { type?: string }).type])).toEqual([["hello", undefined], ["change", "product.updated"]]);
  });

  it("ends when the display is set to another station, and when it is unpaired", async () => {
    let ac = new AbortController();
    let reading = readSse(await open(ac), 2, 4000);
    await settle();
    await must("PATCH", `/v1/stations/${ids.screen}`, A.admin.token, { shows_station_id: ids.pos2 });
    expect(await reading).toEqual([{ event: "hello", data: {} }, { event: "ended", data: { reason: "station_changed" } }]);
    ac = new AbortController();
    reading = readSse(await open(ac), 2, 4000);
    await settle();
    await must("POST", "/v1/stations/unpair", tokens.screen, {});
    expect((await reading)[1]).toEqual({ event: "ended", data: { reason: "station_unpaired" } });
    expect((await call("GET", "/v1/customer-screen", { token: tokens.screen })).status).toBe(401);
  });
});
