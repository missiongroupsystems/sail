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
type Brand = { id: string; logo_url: string | null };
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
});
