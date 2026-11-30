import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "../src/modules.js";
import { buildApp } from "../src/app.js";
import { withTransaction } from "../src/db/client.js";
import { billDocumentFor } from "../src/services/checks.js";
import { api, freshDb, seedMerchant, type SeededMerchant, type TestDb } from "./helpers.js";

/**
 * A group may allow one option several times (`max_per_modifier`): a box of four where a flavour can be chosen up to
 * four times. The register counts every unit against the group's minimum and maximum, and each option against its own
 * maximum, however the option is sent: as one entry with a quantity, or as the same option listed again (kept as one entry).
 */

let db: TestDb;
let A: SeededMerchant;
let call: ReturnType<typeof api>["call"];
const ids = { box: randomUUID(), ondeh: randomUUID(), lapis: randomUUID(), pandan: randomUUID(), group: randomUUID(), menu: randomUUID(), link: randomUUID(), qrLink: randomUUID(), kitchen: randomUUID(), area: randomUUID(), table: randomUUID() };

type Line = { id: string; modifiers: { product_id: string; quantity: number }[] };
type Body = { data: { id: string; lines: Line[] }; code?: string; message?: string };

beforeAll(async () => {
  db = await freshDb();
  call = api(buildApp()).call;
  A = await seedMerchant(db.sql, "Kueh");
  const t = A.admin.token;
  for (const [id, name] of [[ids.ondeh, "Ondeh ondeh"], [ids.lapis, "Kueh lapis"], [ids.pandan, "Pandan"]] as const) await call("POST", "/v1/products", { token: t, body: { id, name, price: 0, kind: "component" } });
  const group = await call("POST", "/v1/modifier-groups", { token: t, body: { id: ids.group, name: "Flavours", min_select: 4, max_select: 4, max_per_modifier: 3, options: [ids.ondeh, ids.lapis, ids.pandan].map((product_id) => ({ product_id })) } });
  expect(group.status, JSON.stringify(group.body)).toBe(201);
  const box = await call("POST", "/v1/products", { token: t, body: { id: ids.box, name: "Kueh box of four", price: 800, modifier_group_ids: [ids.group] } });
  expect(box.status, JSON.stringify(box.body)).toBe(201);
  await call("POST", "/v1/menus", { token: t, body: { id: ids.menu, brand_id: A.brandId, name: "M", sections: [{ name: "All", items: [{ product_id: ids.box }] }] } });
  await call("POST", "/v1/channel-links", { token: t, body: { id: ids.link, channel: "pos", outlet_id: A.outletId, brand_id: A.brandId, menu_id: ids.menu } });
  await call("POST", "/v1/channel-links", { token: t, body: { id: ids.qrLink, channel: "scan_to_order", outlet_id: A.outletId, brand_id: A.brandId, menu_id: ids.menu, hold_orders: true } });
  await call("POST", "/v1/printers", { token: t, body: { id: ids.kitchen, outlet_id: A.outletId, name: "Kitchen", ip: "10.0.0.1", is_default_kitchen: true } });
  await call("POST", "/v1/areas", { token: t, body: { id: ids.area, outlet_id: A.outletId, name: "Main" } });
  await call("POST", "/v1/tables", { token: t, body: { id: ids.table, outlet_id: A.outletId, area_id: ids.area, name: "7" } });
});
afterAll(async () => {
  await db.drop();
});

async function order(): Promise<string> {
  const o = await call<Body>("POST", "/v1/orders", { token: A.admin.token, body: { order_id: randomUUID(), order_type: "takeaway", outlet_id: A.outletId, brand_id: A.brandId } });
  return o.body.data.id;
}
const add = (orderId: string, modifiers: { product_id: string; quantity?: number }[]) =>
  call<Body>("POST", `/v1/orders/${orderId}/lines`, { token: A.admin.token, body: { lines: [{ line_id: randomUUID(), product_id: ids.box, quantity: 1, modifiers: modifiers.map((m) => ({ group_id: ids.group, ...m })) }] } });

describe("modifier quantities", () => {
  it("takes an option several times up to its maximum, and counts every unit towards the group's choices", async () => {
    const res = await add(await order(), [{ product_id: ids.ondeh, quantity: 3 }, { product_id: ids.pandan }]);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.lines[0]!.modifiers.map((m) => [m.product_id, m.quantity])).toEqual([[ids.ondeh, 3], [ids.pandan, 1]]);
  });

  it("refuses more of one option than it allows, or more or fewer units than the group asks for", async () => {
    const id = await order();
    expect((await add(id, [{ product_id: ids.ondeh, quantity: 4 }])).status).toBe(400);
    expect((await add(id, [{ product_id: ids.ondeh, quantity: 3 }, { product_id: ids.pandan, quantity: 2 }])).body.message).toBe("Choose up to 4: Flavours");
    expect((await add(id, [{ product_id: ids.ondeh, quantity: 3 }])).body.message).toBe("Choose 1 more: Flavours");
  });

  it("counts the same option listed twice as one option: it cannot get past the option's maximum that way", async () => {
    const res = await add(await order(), [{ product_id: ids.ondeh, quantity: 2 }, { product_id: ids.ondeh, quantity: 2 }]);
    expect(res.status, JSON.stringify(res.body)).toBe(400);
    expect(res.body.message).toBe("Ondeh ondeh: at most 3 per modifier in Flavours");
  });

  it("keeps the same option listed twice within its maximum as one choice with both quantities", async () => {
    const res = await add(await order(), [{ product_id: ids.ondeh }, { product_id: ids.pandan, quantity: 2 }, { product_id: ids.ondeh }]);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.lines[0]!.modifiers.map((m) => [m.product_id, m.quantity])).toEqual([[ids.ondeh, 2], [ids.pandan, 2]]);
  });
});

describe("a modifier's count wherever the line is shown", () => {
  const box = [{ group_id: ids.group, product_id: ids.ondeh, quantity: 3 }, { group_id: ids.group, product_id: ids.pandan }];

  it("the kitchen ticket and the printed bill say 3× Ondeh ondeh", async () => {
    const id = await order();
    expect((await add(id, box)).status).toBe(200);
    expect((await call("POST", `/v1/orders/${id}/fire`, { token: A.admin.token, body: {} })).status).toBe(200);
    // The ticket as printed (ESC/POS bytes, the × in the printer's code page).
    const [job] = await db.sql<{ payload: string }[]>`select payload from print_jobs where order_id = ${id} and kind = 'kitchen'`;
    const printed = Buffer.from(job!.payload, "base64").toString("latin1");
    expect(printed).toContain("+ 3\u00d7 Ondeh ondeh");
    expect(printed).toContain("+ Pandan");
    const snap = await call<{ data: { checks: { id: string }[] } }>("GET", `/v1/orders/${id}`, { token: A.admin.token });
    const doc = await withTransaction(() => billDocumentFor(snap.body.data.checks[0]!.id, "receipt"));
    expect(doc.lines[0]!.modifiers.map((m) => m.name)).toEqual(["3× Ondeh ondeh", "Pandan"]);
  });

  it("a guest's round, on the staff's list of QR orders and on the guest's phone, says 3× Ondeh ondeh", async () => {
    const t = A.admin.token;
    const o = await call<Body>("POST", "/v1/orders", { token: t, body: { order_id: randomUUID(), order_type: "dine_in", table_id: ids.table, pax: 2, outlet_id: A.outletId, brand_id: A.brandId } });
    expect(o.status, JSON.stringify(o.body)).toBe(201);
    const qr = await call<{ data: { url: string } }>("POST", `/v1/tables/${ids.table}/qr/rotate`, { token: t, body: {} });
    const s = await call<{ data: { guest_token: string } }>("POST", "/v1/guest/sessions", { body: { token: qr.body.data.url.split("/t/")[1]!, device_id: "device-kueh-0001" }, idempotencyKey: null });
    expect(s.status, JSON.stringify(s.body)).toBe(201);
    const g = s.body.data.guest_token;
    const round = await call("POST", "/v1/guest/rounds", { token: g, body: { round_id: randomUUID(), lines: [{ line_id: randomUUID(), product_id: ids.box, quantity: 1, modifiers: box }] } });
    expect(round.status, JSON.stringify(round.body)).toBe(201);
    const rounds = await call<{ data: { order_id: string; lines: { modifiers: string[] }[] }[] }>("GET", `/v1/outlets/${A.outletId}/rounds?status=pending`, { token: t });
    expect(rounds.body.data.find((r) => r.order_id === o.body.data.id)!.lines[0]!.modifiers).toEqual(["3× Ondeh ondeh", "Pandan"]);
    const view = await call<{ data: { lines: { modifiers: string[] }[] } }>("GET", "/v1/guest/order", { token: g });
    expect(view.body.data.lines[0]!.modifiers).toEqual(["3× Ondeh ondeh", "Pandan"]);
  });
});
