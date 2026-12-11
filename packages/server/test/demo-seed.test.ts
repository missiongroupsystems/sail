import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "../src/modules.js";
import { buildApp } from "../src/app.js";
import { DEMO_MERCHANTS, demoSeed, type SeededDemoMerchant } from "../scripts/demo-seed.js";
import { api, freshDb, type TestDb } from "./helpers.js";

/**
 * The hosted demo's seed (examples/preview). A tester gets in with what it prints: the Admin's email and password in
 * the back office, a pairing code for one of the POS stations or kitchen displays, then the documented staff PINs.
 * It runs against a shared remote database, so a second run must change nothing, least of all the passwords.
 */
let db: TestDb;
let call: ReturnType<typeof api>["call"];
let first: SeededDemoMerchant[];

beforeAll(async () => {
  db = await freshDb();
  call = api(buildApp()).call;
  first = await demoSeed(db.url);
});
afterAll(async () => db.drop());

const signIn = (email: string, password: string) => call<{ data: { token: string } }>("POST", "/v1/auth/sign-in", { body: { email, password }, idempotencyKey: null });

async function pairedStation(adminToken: string, stationId: string, kind: "pos" | "display") {
  const code = await call<{ data: { code: string } }>("POST", `/v1/stations/${stationId}/pairing-code`, { token: adminToken, body: {} });
  expect(code.status, JSON.stringify(code.body)).toBe(201);
  const paired = await call<{ data: { station_token: string } }>("POST", "/v1/stations/pair", { body: { code: code.body.data.code, device_label: "demo tester", kind }, idempotencyKey: null });
  expect(paired.status, JSON.stringify(paired.body)).toBe(200);
  return paired.body.data.station_token;
}

describe("demo seed", () => {
  it("creates a US and an EU VAT merchant, each with a generated Admin password that signs in", async () => {
    expect(first.map((s) => s.key)).toEqual(["us", "eu"]);
    for (const s of first) {
      expect(s.adminPassword).toMatch(/^[\w-]{24}$/);
      const [settings] = await db.sql<{ currency: string; tax_mode: string; tips_enabled: boolean }[]>`select currency, tax_mode, tips_enabled from merchant_settings where merchant_id = ${s.merchantId}`;
      expect(settings).toEqual(s.key === "us" ? { currency: "USD", tax_mode: "exclusive", tips_enabled: true } : { currency: "EUR", tax_mode: "inclusive", tips_enabled: false });
      expect((await signIn(s.adminEmail, s.adminPassword!)).status).toBe(201);
    }
    expect(first[0]!.adminPassword).not.toBe(first[1]!.adminPassword);
  });

  it("gives each merchant a menu with modifiers, tax classes in use, tables, a terminal tender and Scan to Order", async () => {
    for (const s of first) {
      const [counts] = await db.sql<{ items: number; with_modifiers: number; tax_classes: number; tables: number; guest_links: number }[]>`
        select (select count(*)::int from menu_items where merchant_id = ${s.merchantId}) as items,
               (select count(distinct product_id)::int from product_modifier_groups where merchant_id = ${s.merchantId}) as with_modifiers,
               (select count(distinct coalesce(p.tax_class_id::text, 'default'))::int from products p join menu_items i on i.product_id = p.id where p.merchant_id = ${s.merchantId}) as tax_classes,
               (select count(*)::int from tables where merchant_id = ${s.merchantId}) as tables,
               (select count(*)::int from channel_links where merchant_id = ${s.merchantId} and channel = 'scan_to_order' and enabled) as guest_links`;
      expect(counts!.items).toBeGreaterThanOrEqual(10);
      expect(counts!.with_modifiers).toBeGreaterThanOrEqual(3);
      // Two tax classes on the menu, so a mixed bill shows two tax lines in either regime.
      expect(counts!.tax_classes).toBe(2);
      expect(counts!.tables).toBeGreaterThanOrEqual(8);
      expect(counts!.guest_links).toBe(1);
      const terminal = await db.sql`select 1 from tender_types t join payment_provider_accounts a on a.merchant_id = t.merchant_id and a.provider = t.provider where t.merchant_id = ${s.merchantId} and t.provider = 'simulator' and t.terminal_id = 'sim-1'`;
      expect(terminal.length).toBe(1);
      expect(s.posStationIds.length).toBe(3);
      expect(s.kitchenDisplayIds.length).toBe(2);
      // No brand accent: the guest app draws ink until a merchant chooses a colour (round-one D-3, guest 1).
      const accents = await db.sql<{ accent_color: string | null }[]>`select accent_color from brands where merchant_id = ${s.merchantId}`;
      expect(accents.length).toBeGreaterThan(0);
      expect(accents.every((b) => b.accent_color === null)).toBe(true);
    }
  });

  it("gives Sample Diner two brands, one with two outlets, each outlet with tables, its brand's menu and a POS station; Sample Café keeps one of each", async () => {
    const [us, eu] = first;
    const outlets = await db.sql<{ id: string; outlet: string; brand: string; tables: number; pos_menus: string[]; pos_stations: number; open_days: number }[]>`
      select o.id, o.name as outlet, b.name as brand,
             (select count(*)::int from tables t where t.outlet_id = o.id) as tables,
             (select array_agg(m.brand_id::text) from channel_links l join menus m on m.id = l.menu_id where l.outlet_id = o.id and l.channel = 'pos') as pos_menus,
             (select count(*)::int from stations s where s.outlet_id = o.id and s.kind = 'pos' and s.brand_id = o.brand_id) as pos_stations,
             (select count(*)::int from jsonb_object_keys(o.hours)) as open_days
      from outlets o join brands b on b.id = o.brand_id where o.merchant_id = ${us!.merchantId} order by o.created_at`;
    expect(outlets.map((o) => [o.brand, o.outlet])).toEqual([
      ["Sample Diner", "Sample Diner · Main Street"],
      ["Sample Diner", "Sample Diner · Old Town"],
      ["Sample Burger Bar", "Sample Burger Bar · Market Hall"],
    ]);
    // The first outlet is the one the seed reports, with its stations as before.
    expect(outlets[0]!.id).toBe(us!.outletId);
    const brandIds = (await db.sql<{ id: string }[]>`select id::text from brands where merchant_id = ${us!.merchantId} order by created_at`).map((b) => b.id);
    for (const o of outlets) {
      expect(o.tables, o.outlet).toBeGreaterThanOrEqual(3);
      expect(o.pos_stations, o.outlet).toBeGreaterThanOrEqual(1);
      expect(o.open_days, o.outlet).toBe(7);
      // The POS sells the outlet's own brand's menu.
      expect(o.pos_menus, o.outlet).toEqual([brandIds[o.brand === "Sample Diner" ? 0 : 1]]);
    }
    // A new outlet's station pairs and takes the merchant's PINs, as the first outlet's do.
    const [station] = await db.sql<{ id: string }[]>`select id from stations where outlet_id = ${outlets[2]!.id} and kind = 'pos'`;
    const admin = (await signIn(us!.adminEmail, us!.adminPassword!)).body.data.token;
    const token = await pairedStation(admin, station!.id, "pos");
    expect((await call("POST", "/v1/stations/sessions", { token, body: { pin: DEMO_MERCHANTS[0]!.staff[1]![2] } })).status).toBe(201);
    const cafe = await db.sql`select o.id from outlets o where o.merchant_id = ${eu!.merchantId}`;
    const cafeBrands = await db.sql`select id from brands where merchant_id = ${eu!.merchantId}`;
    expect([cafe.length, cafeBrands.length]).toEqual([1, 1]);
  });

  it("a new merchant's seed rules start when it is set up, never on 1 Jan 1970 (office 4)", async () => {
    for (const s of first) {
      const rows = await db.sql<{ rule_key: string; effective_from: Date }[]>`select rule_key, effective_from from pricing_rules where merchant_id = ${s.merchantId} and note = 'seed'`;
      expect(rows.length).toBeGreaterThan(0);
      const [made] = await db.sql<{ created_at: Date }[]>`select created_at from merchants where id = ${s.merchantId}`;
      for (const r of rows) {
        expect(r.effective_from.getUTCFullYear(), r.rule_key).toBeGreaterThan(2000);
        // From the moment the merchant was set up (to the second): the rules price its first order.
        expect(Math.abs(r.effective_from.getTime() - made!.created_at.getTime()), r.rule_key).toBeLessThan(60_000);
        expect(r.effective_from.getTime(), r.rule_key).toBeLessThanOrEqual(Date.now());
      }
    }
  });

  it("every documented PIN signs in on a paired POS, with the documented role, and a kitchen display pairs without one", async () => {
    for (const s of first) {
      const spec = DEMO_MERCHANTS.find((d) => d.key === s.key)!;
      const admin = (await signIn(s.adminEmail, s.adminPassword!)).body.data.token;
      const station = await pairedStation(admin, s.posStationIds[1]!, "pos");
      for (const [name, role, pin] of [[spec.admin.name, "admin", spec.admin.pin], ...spec.staff] as const) {
        const res = await call<{ data: { staff: { name: string; role: string } } }>("POST", "/v1/stations/sessions", { token: station, body: { pin } });
        expect(res.status, `${name}: ${JSON.stringify(res.body)}`).toBe(201);
        expect(res.body.data.staff).toMatchObject({ name, role });
      }
      await pairedStation(admin, s.kitchenDisplayIds[0]!, "display");
    }
  });

  it("a second run changes nothing and leaves the first passwords working", async () => {
    const before = await db.sql<{ n: number }[]>`select (select count(*) from merchants) + (select count(*) from products) + (select count(*) from staff) + (select count(*) from stations) + (select count(*) from tables) as n`;
    const again = await demoSeed(db.url);
    expect(again.map((s) => s.adminPassword)).toEqual([null, null]);
    expect(again.map((s) => [s.merchantId, s.outletId, s.posStationIds, s.kitchenDisplayIds])).toEqual(first.map((s) => [s.merchantId, s.outletId, s.posStationIds, s.kitchenDisplayIds]));
    const after = await db.sql<{ n: number }[]>`select (select count(*) from merchants) + (select count(*) from products) + (select count(*) from staff) + (select count(*) from stations) + (select count(*) from tables) as n`;
    expect(after[0]!.n).toBe(before[0]!.n);
    for (const s of first) expect((await signIn(s.adminEmail, s.adminPassword!)).status).toBe(201);
  });
});
