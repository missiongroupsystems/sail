import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { addressLabel, createAddressLookup, setAddressLookupForTests, type AddressLookup } from "../src/services/addresses.js";
import { resetGuestRateLimitsForTests } from "../src/services/guest.js";
import { bootWorld, type Call, type World } from "./world.js";
import type { TestDb } from "./helpers.js";

/**
 * Singapore address suggestions from OneMap. OneMap is always mocked here: the server signs in once, keeps the token,
 * renews it before it expires and once when refused, and any failure answers no suggestions rather than an error.
 * The account and the token never reach a log or a response.
 */
const EMAIL = "onemap-account@example.test";
const PASSWORD = "onemap-password-not-for-logs";
const DAY = 24 * 3_600_000;
const T0 = Date.UTC(2026, 11, 15, 8);

const ROW = { SEARCHVAL: "HARBOUR VIEW TOWER", BLK_NO: "10", ROAD_NAME: "HARBOUR AVENUE", BUILDING: "HARBOUR VIEW TOWER", ADDRESS: "10 HARBOUR AVENUE HARBOUR VIEW TOWER SINGAPORE 018956", POSTAL: "018956", LATITUDE: "1.2838", LONGITUDE: "103.8591" };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** A fake OneMap: counts sign-ins and searches; each sign-in issues a new token valid 3 days from the fake clock. */
function fakeOneMap(opts: { search?: (auth: string, url: URL) => Response | Promise<Response>; signInDelayMs?: number } = {}) {
  const clock = { now: T0 };
  const calls = { signIn: 0, search: 0, auths: [] as string[] };
  let issued = 0;
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    const u = new URL(url);
    if (u.pathname === "/api/auth/post/getToken") {
      calls.signIn++;
      expect(JSON.parse(String(init.body))).toEqual({ email: EMAIL, password: PASSWORD });
      if (opts.signInDelayMs) await new Promise((r) => setTimeout(r, opts.signInDelayMs));
      issued++;
      return json(200, { access_token: `token-${issued}`, expiry_timestamp: String((clock.now + 3 * DAY) / 1000) });
    }
    calls.search++;
    const auth = new Headers(init.headers).get("authorization") ?? "";
    calls.auths.push(auth);
    expect(init.signal, "every OneMap call has a timeout").toBeInstanceOf(AbortSignal);
    return opts.search ? opts.search(auth, u) : json(200, { found: 1, results: [ROW] });
  });
  const warnings: string[] = [];
  const lookup = createAddressLookup({ email: EMAIL, password: PASSWORD, fetch, now: () => clock.now, warn: (m) => void warnings.push(m) });
  return { lookup, fetch, calls, clock, warnings };
}

describe("the OneMap client", () => {
  it("signs in once and reuses the token across searches", async () => {
    const m = fakeOneMap();
    await m.lookup.search("harbour");
    await m.lookup.search("quayside");
    await m.lookup.search("018956");
    expect(m.calls.signIn).toBe(1);
    expect(m.calls.auths).toEqual(["token-1", "token-1", "token-1"]);
  });

  it("asks OneMap for the text with its address details, and fills the label as block road, building, Singapore postal", async () => {
    let asked: URL | null = null;
    const m = fakeOneMap({ search: (_a, u) => ((asked = u), json(200, { results: [ROW, { ...ROW, BUILDING: "NIL", BLK_NO: "8" }, ROW] })) });
    const out = await m.lookup.search("  10  harbour ");
    expect(asked!.searchParams.get("searchVal")).toBe("10 harbour");
    expect(asked!.searchParams.get("returnGeom")).toBe("Y");
    expect(asked!.searchParams.get("getAddrDetails")).toBe("Y");
    expect(out).toEqual([
      { label: "10 HARBOUR AVENUE, HARBOUR VIEW TOWER, Singapore 018956", postal_code: "018956", block: "10", road: "HARBOUR AVENUE", building: "HARBOUR VIEW TOWER", lat: 1.2838, lng: 103.8591 },
      { label: "8 HARBOUR AVENUE, Singapore 018956", postal_code: "018956", block: "8", road: "HARBOUR AVENUE", building: null, lat: 1.2838, lng: 103.8591 },
    ]);
    expect(addressLabel({ block: null, road: "ORCHARD ROAD", building: null, postal_code: null })).toBe("ORCHARD ROAD");
  });

  it("answers at most 8 suggestions", async () => {
    const m = fakeOneMap({ search: () => json(200, { results: Array.from({ length: 10 }, (_, i) => ({ ...ROW, BLK_NO: String(i + 1) })) }) });
    expect(await m.lookup.search("harbour")).toHaveLength(8);
  });

  it("renews the token an hour before it expires, not before", async () => {
    const m = fakeOneMap();
    await m.lookup.search("harbour");
    m.clock.now += 3 * DAY - 2 * 3_600_000;
    await m.lookup.search("orchard");
    expect(m.calls.signIn).toBe(1);
    m.clock.now += 1.5 * 3_600_000;
    await m.lookup.search("tampines");
    expect(m.calls.signIn).toBe(2);
    expect(m.calls.auths).toEqual(["token-1", "token-1", "token-2"]);
  });

  it("renews once when OneMap refuses the token, and asks again with the new one", async () => {
    const m = fakeOneMap({ search: (auth) => (auth === "token-1" ? json(401, { error: "expired" }) : json(200, { results: [ROW] })) });
    expect(await m.lookup.search("harbour")).toHaveLength(1);
    expect(m.calls.signIn).toBe(2);
    expect(m.calls.auths).toEqual(["token-1", "token-2"]);
  });

  it("does not loop when OneMap keeps refusing: one renewal, then no suggestions", async () => {
    const m = fakeOneMap({ search: () => json(401, { error: "nope" }) });
    expect(await m.lookup.search("harbour")).toEqual([]);
    expect(m.calls.signIn).toBe(2);
    expect(m.calls.search).toBe(2);
  });

  it("shares one sign-in between searches that arrive together", async () => {
    const m = fakeOneMap({ signInDelayMs: 30 });
    const out = await Promise.all(["harbour", "orchard", "tampines", "jurong", "changi"].map((q) => m.lookup.search(q)));
    expect(out.every((r) => r.length === 1)).toBe(true);
    expect(m.calls.signIn).toBe(1);
  });

  it("shares one renewal when searches together find the token refused", async () => {
    let refuse: string | null = null;
    const m = fakeOneMap({ signInDelayMs: 20, search: (auth) => (auth === refuse ? json(401, {}) : json(200, { results: [ROW] })) });
    await m.lookup.search("warm up");
    refuse = "token-1";
    const out = await Promise.all(["orchard", "tampines", "jurong"].map((q) => m.lookup.search(q)));
    expect(out.every((r) => r.length === 1)).toBe(true);
    expect(m.calls.signIn).toBe(2);
  });

  it("shares one renewal when searches together find the token about to expire", async () => {
    const m = fakeOneMap({ signInDelayMs: 20 });
    await m.lookup.search("warm up");
    m.clock.now += 3 * DAY;
    await Promise.all(["orchard", "tampines", "jurong"].map((q) => m.lookup.search(q)));
    expect(m.calls.signIn).toBe(2);
  });

  it("does not send text under 3 characters", async () => {
    const m = fakeOneMap();
    expect(await m.lookup.search("10")).toEqual([]);
    expect(await m.lookup.search("  a ")).toEqual([]);
    expect(m.fetch).not.toHaveBeenCalled();
  });

  it("answers a repeated query from its cache for a few minutes", async () => {
    const m = fakeOneMap();
    await m.lookup.search("Harbour");
    await m.lookup.search("harbour ");
    expect(m.calls.search).toBe(1);
    m.clock.now += 6 * 60_000;
    await m.lookup.search("harbour");
    expect(m.calls.search).toBe(2);
  });

  it("answers no suggestions, without throwing, when OneMap errors, is unreachable or does not answer in time", async () => {
    const failing = [
      () => json(500, { error: "down" }),
      () => Promise.reject(new TypeError("fetch failed")),
      () => Promise.reject(new DOMException("The operation was aborted due to timeout", "TimeoutError")),
      () => new Response("<html>not json</html>", { status: 200 }),
    ];
    for (const f of failing) {
      const m = fakeOneMap({ search: f });
      await expect(m.lookup.search("harbour")).resolves.toEqual([]);
      expect(m.warnings).toHaveLength(1);
    }
  });

  it("gives up on a OneMap that hangs after 3 seconds", async () => {
    const m = fakeOneMap({ search: (_a, _u) => new Promise<Response>(() => {}) });
    // The fake never answers; only the request's own timeout ends the wait.
    m.fetch.mockImplementation(async (url: string, init: RequestInit) => {
      if (url.includes("getToken")) return json(200, { access_token: "t", expiry_timestamp: String((m.clock.now + 3 * DAY) / 1000) });
      return new Promise<Response>((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason)));
    });
    const started = Date.now();
    await expect(m.lookup.search("harbour")).resolves.toEqual([]);
    expect(Date.now() - started).toBeGreaterThanOrEqual(2_900);
    expect(Date.now() - started).toBeLessThan(4_500);
    expect(m.warnings).toEqual(["address lookup unavailable: OneMap did not answer in time"]);
  }, 10_000);

  it("warns at most once a minute while OneMap keeps failing", async () => {
    const m = fakeOneMap({ search: () => json(503, {}) });
    for (const q of ["aaa", "bbb", "ccc"]) await m.lookup.search(q);
    expect(m.warnings).toHaveLength(1);
    m.clock.now += 61_000;
    await m.lookup.search("ddd");
    expect(m.warnings).toHaveLength(2);
  });

  it("never puts the account or the token in a warning or a suggestion", async () => {
    const m = fakeOneMap({ search: (auth) => (auth === "token-1" ? json(401, {}) : json(500, { echo: auth })) });
    const out = await m.lookup.search("harbour");
    const said = JSON.stringify([out, m.warnings]);
    for (const secret of [EMAIL, PASSWORD, "token-1", "token-2"]) expect(said).not.toContain(secret);
  });

  it("is off without both settings: no calls out, and a warning only when one of the two is set", async () => {
    const fetch = vi.fn();
    const warnings: string[] = [];
    const off = createAddressLookup({ fetch, warn: (w) => void warnings.push(w) });
    expect(off.enabled).toBe(false);
    expect(await off.search("harbour")).toEqual([]);
    expect(warnings).toEqual([]);
    const half = createAddressLookup({ email: EMAIL, fetch, warn: (w) => void warnings.push(w) });
    expect(half.enabled).toBe(false);
    expect(await half.search("harbour")).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
    expect(warnings).toEqual(["address lookup is off: set both ONEMAP_EMAIL and ONEMAP_PASSWORD"]);
  });
});

describe("addresses.search and the merchant's address_lookup", () => {
  let db: TestDb;
  let call: Call;
  let w: World;
  beforeAll(async () => {
    ({ db, call, w } = await bootWorld());
  });
  afterAll(async () => {
    setAddressLookupForTests(null);
    await db.drop();
  });
  afterEach(async () => {
    setAddressLookupForTests(null);
    await resetGuestRateLimitsForTests();
  });
  const search = (token: string | undefined, q: string) => call<{ data: { label: string }[] }>("GET", `/v1/addresses/search?q=${encodeURIComponent(q)}`, { token });
  const merchant = (token: string) => call<{ data: { address_lookup: boolean } }>("GET", "/v1/merchant", { token });

  it("is off without the settings: the merchant says so and a search answers an empty list without calling out", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    try {
      expect((await merchant(w.m.admin.token)).body.data.address_lookup).toBe(false);
      const r = await search(w.m.admin.token, "harbour");
      expect(r.status).toBe(200);
      expect(r.body.data).toEqual([]);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("answers OneMap's suggestions to a back-office session, a station and a PIN session, and the merchant says lookup is on", async () => {
    const m = fakeOneMap();
    setAddressLookupForTests(m.lookup);
    expect((await merchant(w.m.admin.token)).body.data.address_lookup).toBe(true);
    expect((await merchant(w.stationToken)).body.data.address_lookup).toBe(true);
    for (const token of [w.m.admin.token, w.stationToken, w.pins.server]) {
      const r = await search(token, "harbour");
      expect(r.status).toBe(200);
      expect(r.body.data.map((s) => s.label)).toEqual(["10 HARBOUR AVENUE, HARBOUR VIEW TOWER, Singapore 018956"]);
    }
    const r = await search(w.m.admin.token, "harbour");
    expect(JSON.stringify(r.body)).not.toMatch(/token-1|onemap-password|onemap-account/);
  });

  it("refuses a caller without a session, and never asks OneMap for it", async () => {
    const m = fakeOneMap();
    setAddressLookupForTests(m.lookup);
    expect((await search(undefined, "harbour")).status).toBe(401);
    expect((await search("not-a-token", "harbour")).status).toBe(401);
    expect(m.fetch).not.toHaveBeenCalled();
  });

  it("answers an empty list for text under 3 characters without asking OneMap", async () => {
    const m = fakeOneMap();
    setAddressLookupForTests(m.lookup);
    const r = await search(w.m.admin.token, "10");
    expect(r.body.data).toEqual([]);
    expect(m.fetch).not.toHaveBeenCalled();
  });

  it("answers an empty list, not an error, when OneMap fails", async () => {
    setAddressLookupForTests(fakeOneMap({ search: () => json(502, {}) }).lookup);
    const r = await search(w.m.admin.token, "harbour");
    expect(r.status).toBe(200);
    expect(r.body.data).toEqual([]);
  });

  it("limits each session to 60 searches a minute", async () => {
    const lookup: AddressLookup = { enabled: true, search: async () => [] };
    setAddressLookupForTests(lookup);
    for (let i = 0; i < 60; i++) expect((await search(w.m.admin.token, `query ${i}`)).status).toBe(200);
    const limited = await search(w.m.admin.token, "one more");
    expect(limited.status).toBe(429);
    // Another session has its own allowance.
    expect((await search(w.m.manager.token, "one more")).status).toBe(200);
  }, 30_000);
});
