import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Sql } from "postgres";
import "../src/modules.js";
import { buildApp, type App } from "../src/app.js";
import { drainPaymentOutbox } from "../src/services/payment-intents.js";
import { startSimulator, type Simulator } from "../scripts/payment-simulator.js";
import { api, freshDb, seedMerchant, type SeededMerchant, type TestDb } from "./helpers.js";

/**
 * An order is closed only by the request that holds its row lock. `maybeComplete` drops empty bills just before it
 * marks the order completed, so the probe wraps `dropEmptyBills`: from a separate connection it tries to take the
 * order's row lock without waiting, and must be refused with lock_not_available (55P03).
 */
const probe = vi.hoisted(() => ({ sql: null as Sql | null, seen: new Map<string, string>() }));

vi.mock("../src/services/checks.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/services/checks.js")>();
  return {
    ...real,
    dropEmptyBills: async (orderId: string) => {
      if (probe.sql) {
        try {
          // begin() rolls back when the statement throws; nowait means the probe never queues behind the lock.
          await probe.sql.begin((tx) => tx`select id from orders where id = ${orderId} for update nowait`);
          probe.seen.set(orderId, "unlocked");
        } catch (e) {
          probe.seen.set(orderId, (e as { code?: string }).code ?? String(e));
        }
      }
      await real.dropEmptyBills(orderId);
    },
  };
});

let db: TestDb;
let app: App;
let sim: Simulator;
let A: SeededMerchant;
let call: ReturnType<typeof api>["call"];
let serverPin: string;
let cashierPin: string;
const ids = { kopi: randomUUID(), menu: randomUUID(), posLink: randomUUID(), qrLink: randomUUID(), area: randomUUID(), table: randomUUID(), kitchen: randomUUID(), station: randomUUID(), cash: randomUUID(), terminal: randomUUID() };

type Snap = { id: string; status: string; lines: { status: string; source: string }[]; checks: { id: string; balance: number; totals: { total: number } }[] };
type Body = { data: Snap };

beforeAll(async () => {
  sim = await startSimulator({ auto: false, deliver: async (d) => void (await app.request(new URL(d.url).pathname, { method: "POST", headers: d.headers, body: d.body })) });
  db = await freshDb({ GUEST_APP_URL: "https://order.example.test", PAYMENT_SIMULATOR_URL: sim.url });
  app = buildApp();
  call = api(app).call;
  A = await seedMerchant(db.sql, "Close Lock");
  const t = A.admin.token;
  const must = async (path: string, body: unknown, method = "POST") => {
    const r = await call(method, path, { token: t, body });
    if (r.status >= 300) throw new Error(`${path} -> ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  };
  await must("/v1/products", { id: ids.kopi, name: "Kopi", price: 180 });
  await must("/v1/menus", { id: ids.menu, brand_id: A.brandId, name: "M", sections: [{ name: "All", items: [{ product_id: ids.kopi }] }] });
  await must("/v1/channel-links", { id: ids.posLink, channel: "pos", outlet_id: A.outletId, brand_id: A.brandId, menu_id: ids.menu });
  await must("/v1/printers", { id: ids.kitchen, outlet_id: A.outletId, name: "Kitchen", ip: "10.0.0.1", is_default_kitchen: true });
  await must("/v1/channel-links", { id: ids.qrLink, channel: "scan_to_order", outlet_id: A.outletId, brand_id: A.brandId, menu_id: ids.menu, hold_orders: true });
  await must("/v1/areas", { id: ids.area, outlet_id: A.outletId, name: "Main" });
  await must("/v1/tables", { id: ids.table, outlet_id: A.outletId, area_id: ids.area, name: "7" });
  await must("/v1/tender-types", { id: ids.cash, name: "Cash", is_cash: true });
  await must("/v1/tender-types", { id: ids.terminal, name: "Card (terminal)", is_terminal: true, provider: "simulator", terminal_id: "term-close-lock" });
  await must("/v1/payment-providers/simulator", { webhook_secret: randomBytes(24).toString("hex") }, "PUT");
  await must("/v1/shifts", { outlet_id: A.outletId, station_id: null, float_cents: 0 });
  await must("/v1/stations", { id: ids.station, outlet_id: A.outletId, brand_id: A.brandId, name: "Floor" });
  const code = (await must(`/v1/stations/${ids.station}/pairing-code`, {})) as { data: { code: string } };
  const paired = await call<{ data: { station_token: string } }>("POST", "/v1/stations/pair", { body: { code: code.data.code, device_label: "iPad" }, idempotencyKey: null });
  const signIn = async (pin: string) => (await call<{ data: { session_token: string } }>("POST", "/v1/stations/sessions", { token: paired.body.data.station_token, body: { pin } })).body.data.session_token;
  serverPin = await signIn("444444");
  cashierPin = await signIn("333333");
  // The probe's own connection: the test client, apart from the register's pool.
  probe.sql = db.sql;
});
afterAll(async () => {
  probe.sql = null;
  await sim.stop();
  await db.drop();
});

const getOrder = async (id: string) => (await call<Body>("GET", `/v1/orders/${id}`, { token: cashierPin })).body.data;

describe("the order row lock is held when an order closes", () => {
  it("a staff reject of the last waiting QR round settles a paid table under the order lock", async () => {
    const seated = await call<Body>("POST", "/v1/orders", { token: serverPin, body: { order_id: randomUUID(), order_type: "dine_in", table_id: ids.table, pax: 2 } });
    expect(seated.status, JSON.stringify(seated.body)).toBe(201);
    const orderId = seated.body.data.id;
    // Staff add a line and send it; a guest round then waits for acceptance.
    expect((await call("POST", `/v1/orders/${orderId}/lines`, { token: serverPin, body: { lines: [{ line_id: randomUUID(), product_id: ids.kopi, quantity: 2 }] } })).status).toBe(200);
    expect((await call("POST", `/v1/orders/${orderId}/fire`, { token: serverPin, body: {} })).status).toBe(200);
    const tableToken = (await call<{ data: { url: string } }>("POST", `/v1/tables/${ids.table}/qr/rotate`, { token: A.admin.token, body: {} })).body.data.url.split("/t/")[1]!;
    const session = await call<{ data: { guest_token: string } }>("POST", "/v1/guest/sessions", { body: { token: tableToken, device_id: "device-close-lock-01" }, idempotencyKey: null });
    expect(session.status, JSON.stringify(session.body)).toBe(201);
    const roundId = randomUUID();
    const round = await call("POST", "/v1/guest/rounds", { token: session.body.data.guest_token, body: { round_id: roundId, lines: [{ line_id: randomUUID(), product_id: ids.kopi, quantity: 1 }] } });
    expect(round.status, JSON.stringify(round.body)).toBe(201);
    // The table pays what it owes while the round waits: the order stays open.
    const before = await getOrder(orderId);
    const paid = await call<Body>("POST", `/v1/checks/${before.checks[0]!.id}/payments`, { token: cashierPin, body: { payment_id: randomUUID(), tender_type_id: ids.cash, amount: before.checks[0]!.balance } });
    expect(paid.status, JSON.stringify(paid.body)).toBe(200);
    expect(paid.body.data.status).not.toBe("completed");
    expect(probe.seen.has(orderId)).toBe(false);

    const rejected = await call<Body>("POST", `/v1/rounds/${roundId}/reject`, { token: serverPin, body: { reason: "Kitchen closed" } });
    expect(rejected.status, JSON.stringify(rejected.body)).toBe(200);
    expect(rejected.body.data.status).toBe("completed");
    expect(probe.seen.get(orderId)).toBe("55P03");
  });

  it("an approved terminal payment that pays the order in full closes it under the order lock", async () => {
    const o = await call<Body>("POST", "/v1/orders", { token: cashierPin, body: { order_id: randomUUID(), order_type: "takeaway", takeaway_ref: "T", outlet_id: A.outletId, brand_id: A.brandId } });
    expect(o.status, JSON.stringify(o.body)).toBe(201);
    const orderId = o.body.data.id;
    expect((await call("POST", `/v1/orders/${orderId}/lines`, { token: cashierPin, body: { lines: [{ line_id: randomUUID(), product_id: ids.kopi, quantity: 1 }] } })).status).toBe(200);
    expect((await call("POST", `/v1/orders/${orderId}/fire`, { token: cashierPin, body: {} })).status).toBe(200);
    const check = (await getOrder(orderId)).checks[0]!;
    const intent = await call<{ data: { id: string } }>("POST", `/v1/checks/${check.id}/payment-intents`, { token: cashierPin, body: { intent_id: randomUUID(), tender_type_id: ids.terminal, amount: check.balance } });
    expect(intent.status, JSON.stringify(intent.body)).toBe(201);
    await drainPaymentOutbox();
    await sim.settle(intent.body.data.id, "approve");

    expect((await getOrder(orderId)).status).toBe("completed");
    expect(probe.seen.get(orderId)).toBe("55P03");
  });
});
