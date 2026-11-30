import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "../src/modules.js";
import { buildApp } from "../src/app.js";
import { api, freshDb, seedMerchant, type SeededMerchant, type TestDb } from "./helpers.js";

/**
 * Two course names are the same when they are the same in the merchant's language (its stored `locale`), as the back
 * office says before the save and as the products import matches a file's course to them. The server's own default
 * language plays no part. Turkish has a dotted and a dotless i: `I` lowers to `ı` and `İ` to `i`, so `Izgara` and
 * `ızgara` are one name there, while `Ince` and `ince` are two.
 */

let db: TestDb;
let call: ReturnType<typeof api>["call"];
let TR: SeededMerchant;
let GB: SeededMerchant;
type Res = { data: { settings: { course_names: string[]; locale: string } }; message?: string; details?: Record<string, unknown> };

const patch = (m: SeededMerchant, body: Record<string, unknown>) => call<Res>("PATCH", "/v1/merchant/settings", { token: m.admin.token, body });
const expectTwice = (r: { status: number; body: Res }, name: string) => {
  expect(r.status, JSON.stringify(r.body)).toBe(400);
  expect(r.body.message).toBe(`The course name ${name} is listed twice`);
  expect(r.body.details).toMatchObject({ field: "course_names" });
};
const expectSaved = (r: { status: number; body: Res }, names: string[]) => {
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  expect(r.body.data.settings.course_names).toEqual(names);
};

beforeAll(async () => {
  db = await freshDb();
  call = api(buildApp()).call;
  TR = await seedMerchant(db.sql, "Lokanta");
  GB = await seedMerchant(db.sql, "Canteen");
  expect((await patch(TR, { locale: "tr-TR" })).status).toBe(200);
  expect((await patch(GB, { locale: "en-GB" })).status).toBe(200);
});
afterAll(async () => {
  await db.drop();
});

describe("duplicate course names, in the merchant's language", () => {
  it("a Turkish merchant: Izgara and ızgara are one name, and so are İçecek and içecek", async () => {
    expectTwice(await patch(TR, { course_names: ["Çorba", "Izgara", "ızgara"] }), "ızgara");
    expectTwice(await patch(TR, { course_names: ["İçecek", "içecek"] }), "içecek");
  });

  it("a Turkish merchant: Ince and ince are two names, dotless and dotted", async () => {
    expectSaved(await patch(TR, { course_names: ["Ince", "ince"] }), ["Ince", "ince"]);
  });

  it("an English merchant: Izgara and ızgara are two names, and Ince and ince are one", async () => {
    expectSaved(await patch(GB, { course_names: ["Izgara", "ızgara"] }), ["Izgara", "ızgara"]);
    expectTwice(await patch(GB, { course_names: ["Ince", "ince"] }), "ince");
  });

  it("a patch that changes the locale too compares in the new one", async () => {
    expectTwice(await patch(GB, { locale: "tr-TR", course_names: ["Izgara", "ızgara"] }), "ızgara");
    expectSaved(await patch(GB, { locale: "tr-TR", course_names: ["Ince", "ince"] }), ["Ince", "ince"]);
    expect((await patch(GB, { locale: "en-GB", course_names: [] })).status).toBe(200);
  });
});
