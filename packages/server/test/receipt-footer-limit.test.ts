import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "../src/modules.js";
import { buildApp } from "../src/app.js";
import { api, freshDb, seedMerchant, type TestDb } from "./helpers.js";

/** A receipt footer is saved with at most 2,000 characters; one stored longer before the limit still reads and is kept. */
let db: TestDb;
let call: ReturnType<typeof api>["call"];
let m: Awaited<ReturnType<typeof seedMerchant>>;
type Res = { data: { settings: { receipt_footer: string | null; tips_enabled: boolean } }; code?: string; message?: string; details?: { field: string; max_length: number } };
const patch = (body: Record<string, unknown>) => call<Res>("PATCH", "/v1/merchant/settings", { token: m.admin.token, body });

beforeAll(async () => {
  db = await freshDb();
  call = api(buildApp()).call;
  m = await seedMerchant(db.sql, "Footer", { preset: "blank", timeZone: "Europe/London", currency: "GBP", locale: "en-GB" });
});
afterAll(async () => db.drop());

describe("receipt_footer is at most 2,000 characters", () => {
  it("2,000 characters are saved", async () => {
    const r = await patch({ receipt_footer: "a".repeat(2000) });
    expect(r.status).toBe(200);
    expect(r.body.data.settings.receipt_footer).toHaveLength(2000);
  });

  it("2,001 characters are refused with a 400 naming the field and the limit", async () => {
    const r = await patch({ receipt_footer: "a".repeat(2001) });
    expect(r.status).toBe(400);
    expect(r.body.code).toBe("validation");
    expect(r.body.message).toContain("receipt_footer");
    expect(r.body.details).toEqual({ field: "receipt_footer", max_length: 2000 });
  });

  it("with a longer footer stored, the settings read and another setting saves, the footer sent back unchanged too", async () => {
    const long = "b".repeat(5000);
    await db.sql`update merchant_settings set receipt_footer = ${long} where merchant_id = ${m.merchantId}`;
    expect((await call<Res>("GET", "/v1/merchant", { token: m.admin.token })).body.data.settings.receipt_footer).toBe(long);
    const r = await patch({ tips_enabled: true });
    expect(r.status).toBe(200);
    expect(r.body.data.settings).toMatchObject({ tips_enabled: true, receipt_footer: long });
    // The back office sends every field on save: the stored footer comes back as it was.
    expect((await patch({ tips_enabled: false, receipt_footer: long })).status).toBe(200);
    expect((await patch({ receipt_footer: `${long}c` })).status).toBe(400);
  });

  it("a stored long footer with a trailing newline, sent back trimmed as the back office does with another field changed, saves the other field", async () => {
    const long = "d".repeat(2500);
    await db.sql`update merchant_settings set receipt_footer = ${`${long}\n`}, tips_enabled = false where merchant_id = ${m.merchantId}`;
    const r = await patch({ tips_enabled: true, receipt_footer: long });
    expect(r.status).toBe(200);
    expect(r.body.data.settings).toMatchObject({ tips_enabled: true, receipt_footer: `${long}\n` });
  });

  it("2,001 characters with white space around them are still refused", async () => {
    const r = await patch({ receipt_footer: `  ${"e".repeat(2001)}\n` });
    expect(r.status).toBe(400);
    expect(r.body.details).toEqual({ field: "receipt_footer", max_length: 2000 });
  });

  it("a footer of white space only is accepted, past the limit too", async () => {
    expect((await patch({ receipt_footer: " ".repeat(2500) })).status).toBe(200);
    expect((await patch({ receipt_footer: `  Thanks${" ".repeat(2500)}` })).body.data.settings.receipt_footer).toBe("Thanks");
  });
});
