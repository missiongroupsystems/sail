import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootWorld, type Call, type World } from "./world.js";
import type { TestDb } from "./helpers.js";

/**
 * Golden reads of a merchant that has never set any course names: an order snapshot, the compiled menu, a kitchen
 * display ticket, the kitchen print job and the bill. The files were recorded before courses existed, so any field a
 * later change adds to these reads for such a merchant fails here. Ids, times, dates and ages differ per run and are replaced
 * with placeholders; everything else, key order included, must match byte for byte.
 */

let db: TestDb;
let call: Call;
let w: World;

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const ISO = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})/g;
const DATE = /\b\d{4}-\d{2}-\d{2}\b/g;
const CLOCK = /\b\d{1,2}:\d{2}(:\d{2})?( ?[ap]m)?/g;
const PRINTED_DATE = /(?<!\d)\d{1,2} [A-Z][a-z]{2} \d{4}\b/g;
const PRINTED_STAMP_PADDED = /(?<!\d)(\d{1,2} [A-Z][a-z]{2} \d{4}), (\d{1,2}:\d{2}(?::\d{2})?(?: ?[ap]m)?)( {2,})/g;
const RECORDED_STAMP = "30 Nov 2026, 2:46 pm";

/** The menu's products and groups are keyed by id, in no fixed order: put them in name order so ids number the same way each run. */
function byName(menu: { products: Record<string, { name: string }>; modifier_groups: Record<string, { name: string }> }) {
  const sorted = <T extends { name: string }>(r: Record<string, T>) => Object.fromEntries(Object.entries(r).sort(([, a], [, b]) => a.name.localeCompare(b.name)));
  return { ...menu, products: sorted(menu.products), modifier_groups: sorted(menu.modifier_groups) };
}

/** Stable text for a read: each id becomes `<id:N>` in order of first appearance; times and dates become placeholders. */
function normalise(value: unknown): string {
  const seen = new Map<string, number>();
  return JSON.stringify(value, null, 2)
    .replace(UUID, (u) => {
      if (!seen.has(u)) seen.set(u, seen.size + 1);
      return `<id:${seen.get(u)}>`;
    })
    .replace(ISO, "<time>")
    .replace(DATE, "<date>")
    .replace(/"age_seconds": \d+/g, '"age_seconds": "<seconds>"')
    // The bill prints its date and time padded to the paper's width, so the padding changes with their length ("2:46 pm",
    // "11:01 pm", "1 Dec 2026"). Pad as if they were as long as when the file was recorded ("30 Nov 2026, 2:46 pm").
    .replace(PRINTED_STAMP_PADDED, (_m, date: string, clock: string, pad: string) => `<date>, <clock>${" ".repeat(Math.max(1, date.length + 2 + clock.length + pad.length - RECORDED_STAMP.length))}`)
    .replace(PRINTED_DATE, "<date>")
    .replace(CLOCK, "<clock>")
    .concat("\n");
}

const must = async <T>(method: string, path: string, token: string, body?: unknown): Promise<T> => {
  const r = await call<T>(method, path, { token, body });
  if (r.status >= 300) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

let orderId: string;
let checkId: string;

beforeAll(async () => {
  ({ db, call, w } = await bootWorld());
  const t = w.m.admin.token;
  const area = randomUUID();
  const table = randomUUID();
  await must("POST", "/v1/areas", t, { id: area, outlet_id: w.m.outletId, name: "Main" });
  await must("POST", "/v1/tables", t, { id: table, outlet_id: w.m.outletId, area_id: area, name: "12" });
  await must("POST", "/v1/display-destinations", t, { outlet_id: w.m.outletId, name: "Hot line", is_default: true });
  const opened = await must<{ data: { id: string } }>("POST", "/v1/orders", w.pins.server, { order_id: randomUUID(), order_type: "dine_in", table_id: table, pax: 2 });
  orderId = opened.data.id;
  await must("POST", `/v1/orders/${orderId}/lines`, w.pins.server, {
    lines: [
      { line_id: randomUUID(), product_id: w.ids.laksa, quantity: 2, seat_no: 1, notes: "No chilli" },
      { line_id: randomUUID(), product_id: w.ids.kopi, quantity: 1 },
    ],
  });
  await must("POST", `/v1/orders/${orderId}/fire`, w.pins.server, {});
  await must("POST", `/v1/orders/${orderId}/lines`, w.pins.server, { lines: [{ line_id: randomUUID(), product_id: w.ids.wine, quantity: 1, hold: true }] });
  const snap = await must<{ data: { checks: { id: string }[] } }>("GET", `/v1/orders/${orderId}`, w.pins.server);
  checkId = snap.data.checks[0]!.id;
});

afterAll(async () => {
  await db?.drop();
});

describe("reads of a merchant with no course names", () => {
  it("order snapshot", async () => {
    const snap = await must<{ data: unknown }>("GET", `/v1/orders/${orderId}`, w.pins.server);
    await expect(normalise(snap.data)).toMatchFileSnapshot("golden/no-courses-order.json");
  });

  it("compiled menu", async () => {
    const menu = await must<{ data: Parameters<typeof byName>[0] }>("GET", `/v1/channel-links/${w.ids.posLink}/menu`, w.pins.server);
    await expect(normalise(byName(menu.data))).toMatchFileSnapshot("golden/no-courses-menu.json");
  });

  it("kitchen display ticket", async () => {
    const list = await must<{ data: unknown[] }>("GET", `/v1/outlets/${w.m.outletId}/kitchen-tickets`, w.pins.server);
    expect(list.data).toHaveLength(1);
    await expect(normalise(list.data)).toMatchFileSnapshot("golden/no-courses-kitchen-ticket.json");
  });

  it("kitchen print job", async () => {
    const jobs = await must<{ data: { kind: string }[] }>("GET", `/v1/outlets/${w.m.outletId}/print-jobs?order_id=${orderId}`, w.pins.server);
    const kitchen = jobs.data.filter((j) => j.kind === "kitchen");
    expect(kitchen).toHaveLength(1);
    await expect(normalise(kitchen)).toMatchFileSnapshot("golden/no-courses-kitchen-print.json");
  });

  it("bill", async () => {
    // Last: printing the bill marks the table as bill requested.
    await must("POST", `/v1/orders/${orderId}/prebill`, w.pins.server, { check_id: checkId });
    const jobs = await must<{ data: { kind: string }[] }>("GET", `/v1/outlets/${w.m.outletId}/print-jobs?order_id=${orderId}`, w.pins.server);
    const bills = jobs.data.filter((j) => j.kind === "prebill");
    expect(bills).toHaveLength(1);
    await expect(normalise(bills)).toMatchFileSnapshot("golden/no-courses-bill.json");
  });
});
