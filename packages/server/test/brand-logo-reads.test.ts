import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "../src/modules.js";
import { buildApp } from "../src/app.js";
import { api, freshDb, seedMerchant, type SeededMerchant, type TestDb } from "./helpers.js";

/**
 * Every read of a brand's logo: an agent is given an https address only, never a data URL's bytes, and is told by
 * has_logo whether there is one; staff, stations and guests get the logo as stored.
 */
let db: TestDb;
let A: SeededMerchant;
let call: ReturnType<typeof api>["call"];
let agentToken: string;
let stationToken: string;
let guestToken: string;
const ids = { product: randomUUID(), menu: randomUUID(), posLink: randomUUID(), qrLink: randomUUID(), area: randomUUID(), table: randomUUID(), station: randomUUID() };
const logo = `data:image/png;base64,${Buffer.alloc(4096, 1).toString("base64")}`;
type MenuBrand = { brand: { logo_url: string | null; has_logo: boolean } };

beforeAll(async () => {
  db = await freshDb({ GUEST_APP_URL: "https://order.example.test" });
  call = api(buildApp()).call;
  A = await seedMerchant(db.sql, "Alpha");
  const t = A.admin.token;
  const must = async (method: string, path: string, body: unknown) => {
    const r = await call(method, path, { token: t, body });
    expect(r.status, `${path} ${JSON.stringify(r.body)}`).toBeLessThan(300);
    return r.body as { data: Record<string, string> };
  };
  await must("PATCH", `/v1/brands/${A.brandId}`, { logo_url: logo });
  await must("POST", "/v1/products", { id: ids.product, name: "Kopi", price: 180 });
  await must("POST", "/v1/menus", { id: ids.menu, brand_id: A.brandId, name: "M", sections: [{ name: "All", items: [{ product_id: ids.product }] }] });
  await must("POST", "/v1/channel-links", { id: ids.posLink, channel: "pos", outlet_id: A.outletId, brand_id: A.brandId, menu_id: ids.menu });
  await must("POST", "/v1/channel-links", { id: ids.qrLink, channel: "scan_to_order", outlet_id: A.outletId, brand_id: A.brandId, menu_id: ids.menu });
  await must("POST", "/v1/areas", { id: ids.area, outlet_id: A.outletId, name: "Main" });
  await must("POST", "/v1/tables", { id: ids.table, outlet_id: A.outletId, area_id: ids.area, name: "12" });
  await must("POST", "/v1/stations", { id: ids.station, outlet_id: A.outletId, brand_id: A.brandId, name: "Floor" });
  const code = (await must("POST", `/v1/stations/${ids.station}/pairing-code`, {})).data.code;
  stationToken = (await call<{ data: { station_token: string } }>("POST", "/v1/stations/pair", { body: { code, device_label: "iPad" }, idempotencyKey: null })).body.data.station_token;
  const url = (await must("POST", `/v1/tables/${ids.table}/qr/rotate`, {})).data.url!;
  const session = await call<{ data: { guest_token: string } }>("POST", "/v1/guest/sessions", { body: { token: url.split("/t/")[1], device_id: "device-logo-read-1" }, idempotencyKey: null });
  expect(session.status, JSON.stringify(session.body)).toBe(201);
  guestToken = session.body.data.guest_token;
  const identity = await call<{ data: { credential: string } }>("POST", "/v1/agent-identities", { token: t, body: { name: "Reader", role: "admin", toolsets: ["pos.read", "config.author"], risk_ceiling: "T1" } });
  agentToken = (await call<{ data: { agent_token: string } }>("POST", "/v1/agent-sessions", { body: { credential: identity.body.data.credential, task_id: "t-1" }, idempotencyKey: null })).body.data.agent_token;
});
afterAll(async () => db.drop());

describe("a brand's logo, read", () => {
  it("menu.get gives an agent no data URL, only has_logo", async () => {
    const r = await call<{ data: MenuBrand }>("GET", `/v1/channel-links/${ids.posLink}/menu`, { token: agentToken });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(JSON.stringify(r.body)).not.toContain("data:");
    expect(r.body.data.brand).toMatchObject({ logo_url: null, has_logo: true });
  });

  it("menu.get gives an agent an https logo as it is", async () => {
    const web = "https://images.example.com/logo.png";
    await db.sql`update brands set logo_url = ${web} where id = ${A.brandId}`;
    try {
      const r = await call<{ data: MenuBrand }>("GET", `/v1/channel-links/${ids.posLink}/menu`, { token: agentToken });
      expect(r.body.data.brand).toMatchObject({ logo_url: web, has_logo: true });
    } finally {
      await db.sql`update brands set logo_url = ${logo} where id = ${A.brandId}`;
    }
  });

  it("menu.get still gives staff, a station and a guest the logo itself", async () => {
    for (const [token, link] of [[A.admin.token, ids.posLink], [stationToken, ids.posLink], [guestToken, ids.qrLink]] as const) {
      const r = await call<{ data: MenuBrand }>("GET", `/v1/channel-links/${link}/menu`, { token });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body.data.brand).toMatchObject({ logo_url: logo, has_logo: true });
    }
  });

  it("brands.create and brands.update never answer an agent with a data URL", async () => {
    // Neither is open to agents today (not exposed over MCP), so an agent is refused; were it opened, the answer would be the agent's shape.
    const made = await call("POST", "/v1/brands", { token: agentToken, body: { name: "Agent Made", logo_url: logo } });
    expect(JSON.stringify(made.body)).not.toContain("data:");
    const renamed = await call("PATCH", `/v1/brands/${A.brandId}`, { token: agentToken, body: { name: "Alpha Renamed" } });
    expect(JSON.stringify(renamed.body)).not.toContain("data:");
    expect([made.status, renamed.status]).toEqual([403, 403]);
    // Staff renaming the same brand get the logo back.
    const office = await call<{ data: { logo_url: string | null } }>("PATCH", `/v1/brands/${A.brandId}`, { token: A.admin.token, body: { name: "Alpha Kitchen" } });
    expect(office.body.data.logo_url).toBe(logo);
  });
});
