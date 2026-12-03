import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LOGO_MAX_BYTES } from "@sail/shared";
import "../src/modules.js";
import { buildApp } from "../src/app.js";
import { api, freshDb, seedMerchant, type SeededMerchant, type TestDb } from "./helpers.js";

/**
 * A brand's logo lives in its row as a small data URL (or an https address): the register takes a PNG, JPEG, WebP or
 * SVG of up to 100 KB, refuses anything else under the field, and takes null to remove it.
 */
let db: TestDb;
let A: SeededMerchant;
let call: ReturnType<typeof api>["call"];
type Brand = { id: string; name: string; logo_url: string | null; has_logo: boolean };
type Refusal = { code: string; message: string; details?: { field?: string } };
const png = (bytes: number) => `data:image/png;base64,${Buffer.alloc(bytes, 1).toString("base64")}`;

beforeAll(async () => {
  db = await freshDb();
  call = api(buildApp()).call;
  A = await seedMerchant(db.sql, "Alpha");
});
afterAll(async () => db.drop());

describe("a brand's logo", () => {
  it("is saved, listed and removed", async () => {
    const t = A.admin.token;
    const made = await call<{ data: Brand }>("POST", "/v1/brands", { token: t, body: { name: "Lantern Bakery", logo_url: png(LOGO_MAX_BYTES) } });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const listed = await call<{ data: Brand[] }>("GET", "/v1/brands", { token: t });
    expect(listed.body.data.find((b) => b.id === made.body.data.id)?.logo_url).toBe(png(LOGO_MAX_BYTES));
    const removed = await call<{ data: Brand }>("PATCH", `/v1/brands/${made.body.data.id}`, { token: t, body: { logo_url: null } });
    expect(removed.status).toBe(200);
    expect(removed.body.data.logo_url).toBeNull();
  });

  it("over 100 KB is refused under the field, on create and on update, and nothing changes", async () => {
    const t = A.admin.token;
    const big = await call<Refusal>("POST", "/v1/brands", { token: t, body: { name: "Too big", logo_url: png(LOGO_MAX_BYTES + 1) } });
    expect(big.status).toBe(400);
    expect(big.body).toMatchObject({ code: "validation", message: "Use an image of 100 KB or less", details: { field: "logo_url" } });
    const [n] = await db.sql<{ n: number }[]>`select count(*)::int as n from brands where name = 'Too big'`;
    expect(n!.n).toBe(0);

    const update = await call<Refusal>("PATCH", `/v1/brands/${A.brandId}`, { token: t, body: { logo_url: png(LOGO_MAX_BYTES + 1) } });
    expect(update.status).toBe(400);
    expect(update.body.details?.field).toBe("logo_url");
    const [row] = await db.sql<{ logo_url: string | null }[]>`select logo_url from brands where id = ${A.brandId}`;
    expect(row!.logo_url).toBeNull();
  });

  it("only an image: another type, or an address that is not https, is refused", async () => {
    const t = A.admin.token;
    const gif = await call<Refusal>("PATCH", `/v1/brands/${A.brandId}`, { token: t, body: { logo_url: "data:image/gif;base64,R0lGODlh" } });
    expect(gif.body).toMatchObject({ message: "Use a PNG, JPEG, WebP or SVG image", details: { field: "logo_url" } });
    const http = await call<Refusal>("PATCH", `/v1/brands/${A.brandId}`, { token: t, body: { logo_url: "http://images.example.com/logo.png" } });
    expect(http.status).toBe(400);
    const https = await call<{ data: Brand }>("PATCH", `/v1/brands/${A.brandId}`, { token: t, body: { logo_url: "https://images.example.com/logo.png" } });
    expect(https.body.data.logo_url).toBe("https://images.example.com/logo.png");
  });

  it("is recorded as a fact, never its bytes: the audit entry and the event say set or removed, and are small", async () => {
    const t = A.admin.token;
    const made = await call<{ data: Brand }>("POST", "/v1/brands", { token: t, body: { name: "Harbour Noodles", logo_url: png(LOGO_MAX_BYTES) } });
    const id = made.body.data.id;
    await call("PATCH", `/v1/brands/${id}`, { token: t, body: { logo_url: png(2048) } });
    await call("PATCH", `/v1/brands/${id}`, { token: t, body: { logo_url: null } });
    const audit = await db.sql<{ action: string; details: Record<string, unknown> }[]>`select action, details from audit_log where target_id = ${id} order by occurred_at`;
    const events = await db.sql<{ payload: Record<string, unknown> }[]>`select payload from events where aggregate_id = ${id} order by seq`;
    expect(audit.map((a) => a.details.logo)).toEqual(["set", "set", "removed"]);
    expect(audit[1]!.details.logo_bytes).toBe(2048);
    expect(events.map((e) => e.payload.logo)).toEqual(["set", "set", "removed"]);
    for (const row of [...audit.map((a) => a.details), ...events.map((e) => e.payload)]) {
      const text = JSON.stringify(row);
      expect(text).not.toContain("data:");
      expect(text.length).toBeLessThan(500);
    }
  });

  it("on create, the event marks a logo only when one was set: none without a logo, set and no bytes with one", async () => {
    const t = A.admin.token;
    const bare = await call<{ data: Brand }>("POST", "/v1/brands", { token: t, body: { name: "Plain Kettle" } });
    const logo = await call<{ data: Brand }>("POST", "/v1/brands", { token: t, body: { name: "Painted Kettle", logo_url: png(1024) } });
    const payload = async (id: string) => (await db.sql<{ payload: Record<string, unknown> }[]>`select payload from events where aggregate_id = ${id} and type = 'brand.created'`)[0]!.payload;
    const none = await payload(bare.body.data.id);
    expect(none).not.toHaveProperty("logo");
    expect(none).not.toHaveProperty("logo_url");
    const set = await payload(logo.body.data.id);
    expect(set.logo).toBe("set");
    expect(set).not.toHaveProperty("logo_url");
    expect(JSON.stringify(set)).not.toContain("data:");
  });

  it("an empty logo is no logo: created as null, and set to empty it is removed like null", async () => {
    const t = A.admin.token;
    const empty = await call<{ data: Brand }>("POST", "/v1/brands", { token: t, body: { name: "Blank Sign", logo_url: "" } });
    expect(empty.status, JSON.stringify(empty.body)).toBe(201);
    expect(empty.body.data).toMatchObject({ logo_url: null, has_logo: false });
    const [stored] = await db.sql<{ logo_url: string | null }[]>`select logo_url from brands where id = ${empty.body.data.id}`;
    expect(stored!.logo_url).toBeNull();
    const created = await db.sql<{ payload: Record<string, unknown> }[]>`select payload from events where aggregate_id = ${empty.body.data.id}`;
    expect(created[0]!.payload).not.toHaveProperty("logo");

    const made = await call<{ data: Brand }>("POST", "/v1/brands", { token: t, body: { name: "Faded Sign", logo_url: png(512) } });
    const id = made.body.data.id;
    const cleared = await call<{ data: Brand }>("PATCH", `/v1/brands/${id}`, { token: t, body: { logo_url: "" } });
    expect(cleared.status, JSON.stringify(cleared.body)).toBe(200);
    expect(cleared.body.data).toMatchObject({ logo_url: null, has_logo: false });
    const [row] = await db.sql<{ logo_url: string | null }[]>`select logo_url from brands where id = ${id}`;
    expect(row!.logo_url).toBeNull();
    const audit = await db.sql<{ details: Record<string, unknown> }[]>`select details from audit_log where target_id = ${id} order by occurred_at`;
    const events = await db.sql<{ payload: Record<string, unknown> }[]>`select payload from events where aggregate_id = ${id} order by seq`;
    expect(audit.map((a) => a.details.logo ?? null)).toEqual(["set", "removed"]);
    expect(events.map((e) => e.payload.logo ?? null)).toEqual(["set", "removed"]);
    // Sent again once there is no logo, an empty logo is no change, as null would be.
    await call("PATCH", `/v1/brands/${id}`, { token: t, body: { name: "Faded Sign Cafe", logo_url: "" } });
    const after = await db.sql<{ payload: Record<string, unknown> }[]>`select payload from events where aggregate_id = ${id} order by seq`;
    expect(after.at(-1)!.payload.logo ?? null).toBeNull();
  });

  it("is marked only when it changes: a rename that sends back the stored logo records no logo", async () => {
    const t = A.admin.token;
    const made = await call<{ data: Brand }>("POST", "/v1/brands", { token: t, body: { name: "Copper Pot", logo_url: png(1024) } });
    const id = made.body.data.id;
    await call("PATCH", `/v1/brands/${id}`, { token: t, body: { name: "Copper Pot Cafe", logo_url: png(1024) } });
    await call("PATCH", `/v1/brands/${id}`, { token: t, body: { logo_url: png(2048) } });
    await call("PATCH", `/v1/brands/${id}`, { token: t, body: { name: "Copper Pot Bistro", logo_url: png(2048) } });
    await call("PATCH", `/v1/brands/${id}`, { token: t, body: { logo_url: null } });
    await call("PATCH", `/v1/brands/${id}`, { token: t, body: { name: "Copper Pot Diner", logo_url: null } });
    const audit = await db.sql<{ details: Record<string, unknown> }[]>`select details from audit_log where target_id = ${id} order by occurred_at`;
    const events = await db.sql<{ payload: Record<string, unknown> }[]>`select payload from events where aggregate_id = ${id} order by seq`;
    expect(audit.map((a) => a.details.logo ?? null)).toEqual(["set", null, "set", null, "removed", null]);
    expect(events.map((e) => e.payload.logo ?? null)).toEqual(["set", null, "set", null, "removed", null]);
    expect(audit[1]!.details).toMatchObject({ name: "Copper Pot Cafe" });
  });

  it("an agent is told whether a brand has a logo, and given an https address but never a data URL's bytes", async () => {
    const t = A.admin.token;
    const data = await call<{ data: Brand }>("POST", "/v1/brands", { token: t, body: { name: "Agent Data Logo", logo_url: png(4096) } });
    const web = await call<{ data: Brand }>("POST", "/v1/brands", { token: t, body: { name: "Agent Web Logo", logo_url: "https://images.example.com/web.png" } });
    const none = await call<{ data: Brand }>("POST", "/v1/brands", { token: t, body: { name: "Agent No Logo" } });
    const identity = await call<{ data: { credential: string } }>("POST", "/v1/agent-identities", { token: t, body: { name: "Reader", role: "manager", toolsets: ["pos.read"], risk_ceiling: "T0" } });
    const session = await call<{ data: { agent_token: string } }>("POST", "/v1/agent-sessions", { body: { credential: identity.body.data.credential, task_id: "t-1" }, idempotencyKey: null });
    const listed = await call<{ data: Brand[] }>("GET", "/v1/brands", { token: session.body.data.agent_token });
    expect(listed.status, JSON.stringify(listed.body)).toBe(200);
    expect(JSON.stringify(listed.body)).not.toContain("data:");
    const by = (id: string) => listed.body.data.find((b) => b.id === id);
    expect(by(data.body.data.id)).toMatchObject({ has_logo: true, logo_url: null });
    expect(by(web.body.data.id)).toMatchObject({ has_logo: true, logo_url: "https://images.example.com/web.png" });
    expect(by(none.body.data.id)).toMatchObject({ has_logo: false, logo_url: null });
    // The back office still gets the logo itself.
    const office = await call<{ data: Brand[] }>("GET", "/v1/brands", { token: t });
    expect(office.body.data.find((b) => b.id === data.body.data.id)?.logo_url).toBe(png(4096));
  });

  it("a brand whose old logo no longer passes is renamed, sent back or left out, and the logo stays as it was", async () => {
    const t = A.admin.token;
    const made = await call<{ data: Brand }>("POST", "/v1/brands", { token: t, body: { name: "Old Mill" } });
    const id = made.body.data.id;
    const legacy = "http://images.example.com/old.png";
    await db.sql`update brands set logo_url = ${legacy} where id = ${id}`;
    const renamed = await call<{ data: Brand }>("PATCH", `/v1/brands/${id}`, { token: t, body: { name: "Old Mill Bakery" } });
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    const sentBack = await call<{ data: Brand }>("PATCH", `/v1/brands/${id}`, { token: t, body: { name: "Old Mill Bakehouse", logo_url: legacy } });
    expect(sentBack.status, JSON.stringify(sentBack.body)).toBe(200);
    expect(sentBack.body.data).toMatchObject({ name: "Old Mill Bakehouse", logo_url: legacy });
    // A new value is still checked.
    const changed = await call<Refusal>("PATCH", `/v1/brands/${id}`, { token: t, body: { logo_url: "http://images.example.com/new.png" } });
    expect(changed.status).toBe(400);
    const [row] = await db.sql<{ logo_url: string | null }[]>`select logo_url from brands where id = ${id}`;
    expect(row!.logo_url).toBe(legacy);
  });
});
