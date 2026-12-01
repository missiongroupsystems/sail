import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootWorld, type Call, type World } from "./world.js";
import type { TestDb } from "./helpers.js";

/**
 * A merchant settings save reaches the outlets: `merchant.settings_updated` is a merchant event (no outlet), which no
 * outlet stream carries, so each live outlet also gets one naming the fields saved (never their values). A POS reads
 * the merchant's settings again on it, so a new `kitchen_late_minutes` judges Late at once, not ten minutes later.
 */

let db: TestDb;
let call: Call;
let w: World;
type Ev = { type: string; aggregate: { kind: string; id: string }; payload: Record<string, unknown> };
const outletEvents = async (outletId: string) => (await call<{ data: Ev[] }>("GET", `/v1/outlets/${outletId}/events?types=merchant.settings_updated&limit=1000`, { token: w.m.admin.token })).body.data;
const save = (body: Record<string, unknown>) => call<{ events: { type: string }[] }>("PATCH", "/v1/merchant/settings", { token: w.m.admin.token, body });

beforeAll(async () => {
  ({ db, call, w } = await bootWorld());
});
afterAll(async () => {
  await db?.drop();
});

describe("a settings save on the outlets' streams", () => {
  it("a new kitchen_late_minutes sends each live outlet merchant.settings_updated with the field's name", async () => {
    const outlets = [w.m.outletId, w.m.outlet2Id];
    const before = await Promise.all(outlets.map(outletEvents));
    const r = await save({ kitchen_late_minutes: 25 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const after = await Promise.all(outlets.map(outletEvents));
    for (const [i, evs] of after.entries()) {
      expect(evs.length - before[i]!.length).toBe(1);
      expect(evs.at(-1)).toMatchObject({ type: "merchant.settings_updated", aggregate: { kind: "merchant", id: w.m.merchantId }, payload: { fields: ["kitchen_late_minutes"] } });
    }
  });

  it("course names alone send menu.updated, not this", async () => {
    const before = (await outletEvents(w.m.outletId)).length;
    expect((await save({ course_names: ["Starters", "Mains"] })).status).toBe(200);
    expect((await outletEvents(w.m.outletId)).length).toBe(before);
  });
});
