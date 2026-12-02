import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "../src/modules.js";
import { buildApp, type App } from "../src/app.js";
import { signSailToken } from "../src/auth/tokens.js";
import { api, freshDb, seedMerchant, type SeededMerchant, type TestDb } from "./helpers.js";

/** When a station's pairing ends, the iPad's PIN session says so as the pairing ending, so the POS goes to pairing (final review B-P15). */
let db: TestDb;
let app: App;
let A: SeededMerchant;
let call: ReturnType<typeof api>["call"];
const station = randomUUID();

beforeAll(async () => {
  db = await freshDb();
  app = buildApp();
  call = api(app).call;
  A = await seedMerchant(db.sql, "Alpha");
  await call("POST", "/v1/stations", { token: A.admin.token, body: { id: station, outlet_id: A.outletId, brand_id: A.brandId, name: "Floor" } });
});
afterAll(async () => db.drop());

const pair = async () => {
  const code = await call<{ data: { code: string } }>("POST", `/v1/stations/${station}/pairing-code`, { token: A.admin.token, body: {} });
  return (await call<{ data: { station_token: string } }>("POST", "/v1/stations/pair", { body: { code: code.body.data.code, device_label: "iPad" }, idempotencyKey: null })).body.data.station_token;
};

describe("a PIN session after its station's pairing ended", () => {
  it("answers 401 with the reason station_unpaired, also once the session is marked ended", async () => {
    const first = await pair();
    const pin = (await call<{ data: { session_token: string } }>("POST", "/v1/stations/sessions", { token: first, body: { pin: "333333" } })).body.data.session_token;
    expect((await call("GET", `/v1/outlets/${A.outletId}/floor`, { token: pin })).status).toBe(200);
    // Another iPad pairs to the station: pairing ends this station's PIN sessions.
    await pair();
    for (const token of [pin, first]) {
      const r = await call<{ code: string; details?: { reason?: string } }>("GET", `/v1/outlets/${A.outletId}/floor`, { token });
      expect(r.status).toBe(401);
      expect(r.body.details?.reason).toBe("station_unpaired");
    }
  });

  // The two times are set by hand: on a slow or coarse clock a sign-in and the next pairing share an instant, and the
  // session belongs to whichever pairing it started under, whatever the times say.
  const sessionOf = (pin: string) => (JSON.parse(Buffer.from(pin.split(".")[1]!, "base64url").toString("utf8")) as { session_id: string }).session_id;
  // Microseconds after one instant, so both times keep them (a timestamp sent as a parameter is cut to milliseconds).
  const sameInstant = async (pin: string, sessionUs: number, pairedUs: number) => {
    await db.sql`update staff_sessions set started_at = timestamptz '2026-01-01 10:00:00+00' + ${sessionUs}::int * interval '1 microsecond' where id = ${sessionOf(pin)}`;
    await db.sql`update stations set paired_at = timestamptz '2026-01-01 10:00:00+00' + ${pairedUs}::int * interval '1 microsecond' where id = ${station}`;
  };

  it("says station_unpaired for a session that started in the same instant as the pairing that ended it", async () => {
    const first = await pair();
    const pin = (await call<{ data: { session_token: string } }>("POST", "/v1/stations/sessions", { token: first, body: { pin: "333333" } })).body.data.session_token;
    await pair();
    for (const [sessionAt, pairedAt] of [[100, 200], [100, 100]] as const) {
      await sameInstant(pin, sessionAt, pairedAt);
      const r = await call<{ code: string; details?: { reason?: string } }>("GET", `/v1/outlets/${A.outletId}/floor`, { token: pin });
      expect(r.status).toBe(401);
      expect(r.body.details?.reason).toBe("station_unpaired");
    }
  });

  it("keeps a session of the new pairing that started in the same instant as that pairing, or a clock tick before it", async () => {
    const token = await pair();
    const pin = (await call<{ data: { session_token: string } }>("POST", "/v1/stations/sessions", { token, body: { pin: "333333" } })).body.data.session_token;
    for (const [sessionAt, pairedAt] of [[100, 100], [100, 200]] as const) {
      await sameInstant(pin, sessionAt, pairedAt);
      expect((await call("GET", `/v1/outlets/${A.outletId}/floor`, { token: pin })).status).toBe(200);
    }
    const [row] = await db.sql<{ ended_at: Date | null }[]>`select ended_at from staff_sessions where id = ${sessionOf(pin)}`;
    expect(row!.ended_at).toBeNull();
  });

  // A PIN token signed before tokens named their pairing: the same session, the same claims, no `pairing`.
  const legacy = async (pin: string) => {
    const { typ: _typ, iat: _iat, exp: _exp, pairing, ...claims } = JSON.parse(Buffer.from(pin.split(".")[1]!, "base64url").toString("utf8")) as Record<string, string | number>;
    expect(pairing).toBeTypeOf("string");
    return signSailToken({ ...(claims as Record<string, string>), typ: "pin" } as Parameters<typeof signSailToken>[0], 3600);
  };

  it("a PIN token without a pairing claim keeps working on the same pairing and says station_unpaired after a pairing again", async () => {
    const token = await pair();
    const pin = await legacy((await call<{ data: { session_token: string } }>("POST", "/v1/stations/sessions", { token, body: { pin: "333333" } })).body.data.session_token);
    expect(JSON.parse(Buffer.from(pin.split(".")[1]!, "base64url").toString("utf8"))).not.toHaveProperty("pairing");
    expect((await call("GET", `/v1/outlets/${A.outletId}/floor`, { token: pin })).status).toBe(200);
    expect((await call("GET", `/v1/outlets/${A.outletId}/floor`, { token: pin })).status).toBe(200);
    await pair();
    const r = await call<{ code: string; details?: { reason?: string } }>("GET", `/v1/outlets/${A.outletId}/floor`, { token: pin });
    expect(r.status).toBe(401);
    expect(r.body.details?.reason).toBe("station_unpaired");
  });

  it("a session simply signed out still says the session ended", async () => {
    const token = await pair();
    const pin = (await call<{ data: { session_token: string } }>("POST", "/v1/stations/sessions", { token, body: { pin: "333333" } })).body.data.session_token;
    await call("POST", "/v1/stations/sessions/end", { token: pin, body: {} });
    const r = await call<{ code: string; message: string; details?: { reason?: string } }>("GET", `/v1/outlets/${A.outletId}/floor`, { token: pin });
    expect(r.status).toBe(401);
    expect(r.body.details?.reason).toBeUndefined();
  });
});
