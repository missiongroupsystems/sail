import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { addressLabel, createAddressLookup, dbAddressBook, setAddressLookupForTests, type AddressBook, type AddressLookup, type AddressSuggestion } from "../src/services/addresses.js";
import { resetGuestRateLimitsForTests } from "../src/services/guest.js";
import { bootWorld, type Call, type World } from "./world.js";
import type { TestDb } from "./helpers.js";

/**
 * Singapore address suggestions from OneMap. OneMap is always mocked here, never called: the server signs in once, keeps
 * the token until it expires (or is refused), backs off after a failed sign-in, keeps every address in the address book
 * and answers from it when OneMap cannot, and any failure answers no suggestions rather than an error. The account and
 * the token never reach a log or a response.
 */
const EMAIL = "onemap-account@example.test";
const PASSWORD = "onemap-password-not-for-logs";
const DAY = 24 * 3_600_000;
const T0 = Date.UTC(2026, 11, 15, 8);

const ROW = { SEARCHVAL: "HARBOUR VIEW TOWER", BLK_NO: "10", ROAD_NAME: "HARBOUR AVENUE", BUILDING: "HARBOUR VIEW TOWER", ADDRESS: "10 HARBOUR AVENUE HARBOUR VIEW TOWER SINGAPORE 018956", POSTAL: "018956", LATITUDE: "1.2838", LONGITUDE: "103.8591" };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/**
 * A fake OneMap, as the real one behaves: a search without an `Authorization` token answers 401 {"message":"Unauthorized"},
 * and so does one with a token that has expired or been revoked. A sign-in answers the account's current token and its
 * expiry (unix seconds), the same token and the same expiry for every sign-in until it expires: signing in again early
 * does not extend it. Only after expiry (or `revoke()`) does a sign-in issue a new token valid 3 days.
 */
function fakeOneMap(opts: { search?: (auth: string, url: URL) => Response | Promise<Response>; signIn?: () => Response | Promise<Response>; signInDelayMs?: number; searchDelayMs?: (url: URL) => number; skewMs?: number; book?: AddressBook; limits?: { merchant: readonly [number, number]; server: readonly [number, number] } } = {}) {
  const clock = { now: T0 };
  /** OneMap's own clock: `skewMs` behind the server's. */
  const om = () => clock.now - (opts.skewMs ?? 0);
  const calls = { signIn: 0, search: 0, auths: [] as string[] };
  let issued = 0;
  let current: { token: string; expiresAt: number } | null = null;
  const valid = (auth: string) => current != null && auth === current.token && om() < current.expiresAt;
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    const u = new URL(url);
    if (u.pathname === "/api/auth/post/getToken") {
      calls.signIn++;
      expect(JSON.parse(String(init.body))).toEqual({ email: EMAIL, password: PASSWORD });
      if (opts.signInDelayMs) await new Promise((r) => setTimeout(r, opts.signInDelayMs));
      if (opts.signIn) return opts.signIn();
      if (!current || om() >= current.expiresAt) current = { token: `token-${++issued}`, expiresAt: om() + 3 * DAY };
      return json(200, { access_token: current.token, expiry_timestamp: String(current.expiresAt / 1000) });
    }
    calls.search++;
    const auth = new Headers(init.headers).get("authorization") ?? "";
    calls.auths.push(auth);
    expect(init.signal, "every OneMap call has a timeout").toBeInstanceOf(AbortSignal);
    const delay = opts.searchDelayMs?.(u);
    if (delay) await new Promise((r) => setTimeout(r, delay));
    if (opts.search) return opts.search(auth, u);
    if (!valid(auth)) return json(401, { message: "Unauthorized" });
    return json(200, { found: 1, results: [ROW] });
  });
  /** OneMap stops accepting the current token before its expiry; the next sign-in issues a new one. */
  const revoke = () => void (current = current && { ...current, expiresAt: -Infinity });
  const warnings: string[] = [];
  const lookup = createAddressLookup({ email: EMAIL, password: PASSWORD, fetch, now: () => clock.now, warn: (m) => void warnings.push(m), book: opts.book, limits: opts.limits });
  return { lookup, fetch, calls, clock, warnings, revoke };
}

/** An address book in memory, counting its reads and writes. */
function memoryBook(seed: AddressSuggestion[] = []) {
  const rows = new Map(seed.map((a) => [`${a.postal_code}|${a.label}`, a]));
  const book: AddressBook & { finds: number; saves: number } = {
    finds: 0,
    saves: 0,
    async find(q, limit) {
      book.finds++;
      const all = [...rows.values()];
      return (/^\d+$/.test(q) ? all.filter((a) => a.postal_code!.startsWith(q)) : all.filter((a) => a.label.toLowerCase().includes(q.toLowerCase()))).slice(0, limit);
    },
    async save(found) {
      book.saves++;
      for (const a of found) rows.set(`${a.postal_code}|${a.label}`, a);
    },
  };
  return { book, rows };
}
const HARBOUR: AddressSuggestion = { label: "10 HARBOUR AVENUE, HARBOUR VIEW TOWER, Singapore 018956", postal_code: "018956", block: "10", road: "HARBOUR AVENUE", building: "HARBOUR VIEW TOWER", lat: 1.2838, lng: 103.8591 };
const MIN = 60_000;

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
    // Only the first line: a second is a note for the rider.
    await m.lookup.search("2 harbour avenue\nCall on arrival, gate code 4411");
    expect(asked!.searchParams.get("searchVal")).toBe("2 harbour avenue");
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

  it("answers 401 to a search without a token, as OneMap does", async () => {
    const m = fakeOneMap();
    const r = await m.fetch("https://www.onemap.gov.sg/api/common/elastic/search?searchVal=x", { signal: AbortSignal.timeout(1000) });
    expect(r.status).toBe(401);
    expect(await r.json()).toEqual({ message: "Unauthorized" });
  });

  it("does not sign in again inside the token's last hour", async () => {
    const m = fakeOneMap();
    await m.lookup.search("harbour");
    m.clock.now += 3 * DAY - 30 * MIN;
    for (const q of ["orchard", "tampines", "jurong", "changi", "bedok"]) expect(await m.lookup.search(q)).toHaveLength(1);
    expect(m.calls.signIn).toBe(1);
    expect(new Set(m.calls.auths)).toEqual(new Set(["token-1"]));
  });

  it("signs in once after the token expires", async () => {
    const m = fakeOneMap();
    await m.lookup.search("harbour");
    m.clock.now += 3 * DAY + 1;
    for (const q of ["orchard", "tampines", "jurong"]) expect(await m.lookup.search(q)).toHaveLength(1);
    expect(m.calls.signIn).toBe(2);
    expect(m.calls.auths).toEqual(["token-1", "token-2", "token-2", "token-2"]);
  });

  it("signs in a few seconds early for clock skew, and only once when OneMap answers the same token", async () => {
    const m = fakeOneMap();
    await m.lookup.search("harbour");
    m.clock.now += 3 * DAY - 5_000;
    for (const q of ["orchard", "tampines", "jurong"]) expect(await m.lookup.search(q)).toHaveLength(1);
    expect(m.calls.signIn).toBe(2);
    expect(m.calls.auths).toEqual(["token-1", "token-1", "token-1", "token-1"]);
  });

  it("signs in once after OneMap refuses the token, and asks again with the new one", async () => {
    const m = fakeOneMap();
    await m.lookup.search("harbour");
    m.clock.now += 2 * MIN;
    m.revoke();
    expect(await m.lookup.search("orchard")).toHaveLength(1);
    expect(await m.lookup.search("tampines")).toHaveLength(1);
    expect(m.calls.signIn).toBe(2);
    expect(m.calls.auths).toEqual(["token-1", "token-1", "token-2", "token-2"]);
  });

  it("does not loop when OneMap keeps refusing: one sign-in, then no suggestions", async () => {
    let refuse = false;
    const m = fakeOneMap({ search: () => (refuse ? json(401, { message: "Unauthorized" }) : json(200, { results: [ROW] })) });
    await m.lookup.search("warm up");
    m.clock.now += 2 * MIN;
    refuse = true;
    expect(await m.lookup.search("harbour")).toEqual([]);
    expect(m.calls.signIn).toBe(2);
    expect(m.calls.search).toBe(3);
    expect(await m.lookup.search("orchard"), "the new token was refused too: backing off").toEqual([]);
    expect(m.calls.signIn).toBe(2);
  });

  it("counts a refusal of a token it has just signed in for as a failed sign-in, and answers from the book while it backs off", async () => {
    // A suspended account: OneMap issues the token, then refuses every search made with it.
    const { book } = memoryBook([HARBOUR]);
    const m = fakeOneMap({ book, search: () => json(401, { message: "Unauthorized" }) });
    for (let i = 0; i < 20; i++) expect(await m.lookup.search(`harbour ${i % 2 ? "avenue" : "view"}`)).toEqual([HARBOUR]);
    expect(m.calls.signIn, "one sign-in for 20 searches").toBe(1);
    expect(m.calls.search).toBe(1);
    m.clock.now += MIN + 1;
    await m.lookup.search("harbour avenue 10");
    expect(m.calls.signIn, "the back-off of a failed sign-in: 1 minute").toBe(2);
    m.clock.now += MIN + 1;
    await m.lookup.search("harbour avenue 8");
    expect(m.calls.signIn, "then 2 minutes").toBe(2);
    m.clock.now += MIN;
    await m.lookup.search("harbour avenue 2");
    expect(m.calls.signIn).toBe(3);
  });

  it("signs in at most once a minute, whatever the expiry says (a server clock ahead of OneMap's)", async () => {
    // The server's clock runs 15 s ahead: near the end, it sees the token expired while OneMap still issues it.
    const { book } = memoryBook([HARBOUR]);
    const m = fakeOneMap({ book, skewMs: 15_000 });
    await m.lookup.search("warm up");
    // OneMap's token expires at T0 - 15 s + 3 days (its time); the server is past that while OneMap is not.
    m.clock.now += 3 * DAY - 14_000;
    for (let i = 0; i < 50; i++) {
      expect(await m.lookup.search(`street ${i}`)).toHaveLength(1);
      m.clock.now += 200;
    }
    expect(m.calls.signIn, "one sign-in in 10 seconds").toBe(2);
    expect(new Set(m.calls.auths)).toEqual(new Set(["token-1"]));
    m.clock.now += MIN;
    expect(await m.lookup.search("orchard")).toHaveLength(1);
    expect(m.calls.signIn).toBe(3);
    expect(m.calls.auths.at(-1)).toBe("token-2");
  });

  it.each([0, 15_000, -15_000])("keeps OneMap answering a search every second across the token's expiry, with at most 2 sign-ins (server clock %i ms ahead)", async (skewMs) => {
    const m = fakeOneMap({ skewMs });
    await m.lookup.search("warm up");
    m.clock.now = T0 + 3 * DAY - 2 * MIN;
    for (let i = 0; i < 4 * 60; i++) {
      // No book: an answer can only come from OneMap.
      expect(await m.lookup.search(`street ${i}`), `second ${i}`).toHaveLength(1);
      m.clock.now += 1_000;
    }
    expect(m.calls.signIn - 1, "sign-ins in the 4 minutes around the expiry").toBeLessThanOrEqual(2);
    expect(m.warnings).toEqual([]);
    expect(m.lookup.status().status).toBe("ok");
  });

  it("signs in at once when OneMap revokes a token it answered again to an early sign-in", async () => {
    const m = fakeOneMap();
    await m.lookup.search("warm up");
    m.clock.now += 3 * DAY - 5_000;
    expect(await m.lookup.search("orchard")).toHaveLength(1);
    expect(m.calls.signIn, "early, the same token").toBe(2);
    m.revoke();
    m.clock.now += 1_000;
    // Issued 3 days ago, not by that sign-in: a revoked token, not a failed sign-in.
    expect(await m.lookup.search("tampines")).toHaveLength(1);
    expect(m.calls.signIn).toBe(3);
    expect(m.calls.auths.at(-1)).toBe("token-2");
    expect(m.lookup.status().status).toBe("ok");
  });

  it("counts a refusal of a token at or past its expiry by our clock as an expiry, even one issued under a minute ago", async () => {
    // Tokens that last 30 s: each expires while its sign-in is still under a minute old.
    let n = 0;
    let current = { token: "", expiresAt: 0 };
    const m = fakeOneMap({
      signIn: () => ((current = { token: `short-${++n}`, expiresAt: m.clock.now + 30_000 }), json(200, { access_token: current.token, expiry_timestamp: String(current.expiresAt / 1000) })),
      search: (auth) => (auth === current.token && m.clock.now < current.expiresAt ? json(200, { results: [ROW] }) : json(401, { message: "Unauthorized" })),
    });
    for (let i = 0; i < 90; i++) {
      expect(await m.lookup.search(`street ${i}`), `second ${i}`).toHaveLength(1);
      m.clock.now += 1_000;
    }
    expect(m.calls.signIn).toBe(3);
    expect(m.warnings).toEqual([]);
  });

  it("with a server clock far ahead of OneMap's, signs in at most once a minute until OneMap's expiry, then once more", async () => {
    // 5 minutes ahead: the server sees the token expired 5 minutes before OneMap does.
    const m = fakeOneMap({ skewMs: 5 * MIN });
    await m.lookup.search("warm up");
    m.clock.now = T0 + 3 * DAY - 7 * MIN;
    const at: number[] = [];
    for (let i = 0; i < 10 * 60; i++) {
      const before = m.calls.signIn;
      expect(await m.lookup.search(`street ${i}`), `second ${i}`).toHaveLength(1);
      if (m.calls.signIn > before) at.push(m.clock.now);
      m.clock.now += 1_000;
    }
    // The bound: one sign-in a minute while the two clocks disagree (6 here), and one at OneMap's own expiry.
    expect(at.length).toBeLessThanOrEqual(7);
    for (let i = 1; i < at.length - 1; i++) expect(at[i]! - at[i - 1]!).toBeGreaterThanOrEqual(MIN);
    expect(m.calls.auths.at(-1)).toBe("token-2");
  });

  it("asks again with the token another search has just signed in for, without signing in itself", async () => {
    const m = fakeOneMap({ searchDelayMs: (u) => (u.searchParams.get("searchVal") === "slow street" && m.calls.signIn === 1 ? 50 : 0) });
    await m.lookup.search("warm up");
    m.clock.now += 2 * MIN;
    m.revoke();
    // The slow search is refused after the quick one has signed in again.
    const out = await Promise.all([m.lookup.search("slow street"), m.lookup.search("quick street")]);
    expect(out.map((r) => r.length)).toEqual([1, 1]);
    expect(m.calls.signIn).toBe(2);
    expect(m.calls.auths.filter((a) => a === "token-2")).toHaveLength(2);
  });

  it("backs off after a failed sign-in: 1 minute, doubling, and a success resets it", async () => {
    let refuse = true;
    const m = fakeOneMap({ signIn: () => (refuse ? json(401, { message: "Unauthorized" }) : json(200, { access_token: "token-ok", expiry_timestamp: String((m.clock.now + 3 * DAY) / 1000) })), search: () => json(200, { results: [ROW] }) });
    for (let i = 0; i < 20; i++) expect(await m.lookup.search(`street ${i}`)).toEqual([]);
    expect(m.calls.signIn, "one sign-in for 20 searches").toBe(1);
    expect(m.calls.search).toBe(0);
    m.clock.now += MIN + 1;
    await m.lookup.search("orchard");
    expect(m.calls.signIn).toBe(2);
    m.clock.now += MIN + 1;
    await m.lookup.search("tampines");
    expect(m.calls.signIn, "2 minutes after the second failure").toBe(2);
    refuse = false;
    m.clock.now += MIN;
    expect(await m.lookup.search("jurong")).toHaveLength(1);
    expect(m.calls.signIn).toBe(3);
    // Reset: the next failure holds off 1 minute again, not 4.
    refuse = true;
    m.clock.now += 3 * DAY;
    await m.lookup.search("changi");
    expect(m.calls.signIn).toBe(4);
    m.clock.now += MIN + 1;
    await m.lookup.search("bedok");
    expect(m.calls.signIn).toBe(5);
  });

  it("backs off 15 minutes at most", async () => {
    const m = fakeOneMap({ signIn: () => json(500, {}) });
    for (let i = 0; i < 8; i++) {
      await m.lookup.search(`street ${i}`);
      m.clock.now += 15 * MIN + 1;
    }
    expect(m.calls.signIn).toBe(8);
  });

  it("shares one sign-in between searches that arrive together", async () => {
    const m = fakeOneMap({ signInDelayMs: 30 });
    const out = await Promise.all(["harbour", "orchard", "tampines", "jurong", "changi"].map((q) => m.lookup.search(q)));
    expect(out.every((r) => r.length === 1)).toBe(true);
    expect(m.calls.signIn).toBe(1);
  });

  it("shares one sign-in when searches together find the token refused", async () => {
    const m = fakeOneMap({ signInDelayMs: 20 });
    await m.lookup.search("warm up");
    m.clock.now += 2 * MIN;
    m.revoke();
    const out = await Promise.all(["orchard", "tampines", "jurong"].map((q) => m.lookup.search(q)));
    expect(out.every((r) => r.length === 1)).toBe(true);
    expect(m.calls.signIn).toBe(2);
  });

  it("shares one sign-in when searches together find the token expired", async () => {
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
    const m = fakeOneMap({ search: (auth) => json(500, { echo: auth }) });
    const out = await m.lookup.search("harbour");
    const said = JSON.stringify([out, m.warnings, m.lookup.status()]);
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

describe("limits on OneMap and the address book", () => {
  const tight = { merchant: [2, MIN] as const, server: [3, MIN] as const };

  it("limits the searches sent to OneMap per merchant and for the whole server, answering an empty list past them", async () => {
    const m = fakeOneMap({ limits: tight });
    expect(await m.lookup.search("aaa street", { merchantId: "A" })).toHaveLength(1);
    expect(await m.lookup.search("bbb street", { merchantId: "A" })).toHaveLength(1);
    expect(await m.lookup.search("ccc street", { merchantId: "A" }), "merchant A is past its limit").toEqual([]);
    expect(await m.lookup.search("ddd street", { merchantId: "B" }), "merchant B has its own").toHaveLength(1);
    expect(await m.lookup.search("eee street", { merchantId: "B" }), "the server is past its ceiling").toEqual([]);
    expect(m.calls.search).toBe(3);
    // Answers from the cache do not count, and are still answered past the limits.
    expect(await m.lookup.search("aaa street", { merchantId: "A" })).toHaveLength(1);
    expect(m.calls.search).toBe(3);
    expect(m.warnings, "a limit is not a OneMap failure").toEqual([]);
    expect(m.lookup.status().status).toBe("ok");
    m.clock.now += MIN;
    expect(await m.lookup.search("ccc street", { merchantId: "A" })).toHaveLength(1);
  });

  it("keeps every address OneMap suggests in the book", async () => {
    const { book, rows } = memoryBook();
    const m = fakeOneMap({ book });
    await m.lookup.search("harbour");
    expect([...rows.values()]).toEqual([HARBOUR]);
  });

  it("asks OneMap for a full postal code the book already has an address at, and keeps what it answers", async () => {
    // A text search saved one of the two addresses at 018956.
    const { book, rows } = memoryBook();
    const EIGHT = { ...ROW, BLK_NO: "8", BUILDING: "NIL" };
    const m = fakeOneMap({ book, search: (_a, u) => json(200, { results: u.searchParams.get("searchVal") === "018956" ? [ROW, EIGHT] : [ROW] }) });
    expect(await m.lookup.search("harbour view")).toEqual([HARBOUR]);
    await vi.waitFor(() => expect(rows.size).toBe(1));
    expect((await m.lookup.search("018956")).map((a) => a.block)).toEqual(["10", "8"]);
    expect(m.calls.search).toBe(2);
    await vi.waitFor(() => expect(rows.size).toBe(2));
    // OneMap down: the book answers, with both.
    const down = fakeOneMap({ book, search: () => json(503, {}) });
    expect((await down.lookup.search("018956")).map((a) => a.block)).toEqual(["10", "8"]);
  });

  it("answers from the book when OneMap fails, is backing off a sign-in, or is past a limit", async () => {
    const { book } = memoryBook([HARBOUR, { ...HARBOUR, label: "8 HARBOUR AVENUE, Singapore 018950", postal_code: "018950", block: "8", building: null }]);
    const down = fakeOneMap({ book, search: () => json(503, {}) });
    expect((await down.lookup.search("harbour ave")).map((a) => a.postal_code)).toEqual(["018956", "018950"]);
    expect((await down.lookup.search("0189")).map((a) => a.postal_code)).toEqual(["018956", "018950"]);
    expect(await down.lookup.search("orchard")).toEqual([]);
    const refused = fakeOneMap({ book, signIn: () => json(401, {}) });
    expect(await refused.lookup.search("HARBOUR VIEW")).toEqual([HARBOUR]);
    expect(await refused.lookup.search("harbour view tower")).toEqual([HARBOUR]);
    expect(refused.calls.signIn).toBe(1);
    const limited = fakeOneMap({ book, limits: { merchant: [0, MIN], server: [0, MIN] } });
    expect(await limited.lookup.search("view tower", { merchantId: "A" })).toEqual([HARBOUR]);
    expect(limited.fetch).not.toHaveBeenCalled();
  });

  it("does not hold the answer for the book's save, and a failed save is a warning", async () => {
    const hanging: AddressBook = { find: async () => [], save: () => new Promise(() => {}) };
    expect(await fakeOneMap({ book: hanging }).lookup.search("harbour")).toHaveLength(1);
    const failing = fakeOneMap({ book: { find: async () => [], save: () => Promise.reject(new Error("deadlock detected")) } });
    expect(await failing.lookup.search("harbour")).toHaveLength(1);
    await vi.waitFor(() => expect(failing.warnings).toEqual(["address book unavailable"]));
  });

  it("still answers OneMap's suggestions when the book cannot be written or read", async () => {
    const broken: AddressBook = { find: () => Promise.reject(new Error("db down")), save: () => Promise.reject(new Error("db down")) };
    const m = fakeOneMap({ book: broken });
    expect(await m.lookup.search("harbour")).toHaveLength(1);
    expect(await m.lookup.search("018956")).toHaveLength(1);
    const down = fakeOneMap({ book: broken, search: () => json(503, {}) });
    expect(await down.lookup.search("harbour")).toEqual([]);
  });

  it("reports ok, then failing with the time of the failure, then ok again, and off without settings", async () => {
    let fail = true;
    const m = fakeOneMap({ search: (auth) => (fail ? json(502, {}) : json(200, { results: [ROW], auth })) });
    expect(m.lookup.status()).toEqual({ status: "ok", failed_at: null });
    await m.lookup.search("harbour");
    expect(m.lookup.status()).toEqual({ status: "failing", failed_at: new Date(T0).toISOString() });
    fail = false;
    await m.lookup.search("orchard");
    expect(m.lookup.status()).toEqual({ status: "ok", failed_at: null });
    const refused = fakeOneMap({ signIn: () => json(401, {}) });
    await refused.lookup.search("harbour");
    expect(refused.lookup.status().status).toBe("failing");
    expect(createAddressLookup({}).status()).toEqual({ status: "off", failed_at: null });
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

  it("answers OneMap's suggestions to a back-office session and a PIN session, and the merchant says lookup is on", async () => {
    const m = fakeOneMap();
    setAddressLookupForTests(m.lookup);
    expect((await merchant(w.m.admin.token)).body.data.address_lookup).toBe(true);
    expect((await merchant(w.stationToken)).body.data.address_lookup).toBe(true);
    for (const token of [w.m.admin.token, w.pins.server]) {
      const r = await search(token, "harbour");
      expect(r.status).toBe(200);
      expect(r.body.data.map((s) => s.label)).toEqual(["10 HARBOUR AVENUE, HARBOUR VIEW TOWER, Singapore 018956"]);
    }
    const r = await search(w.m.admin.token, "harbour");
    expect(JSON.stringify(r.body)).not.toMatch(/token-1|onemap-password|onemap-account/);
  });

  it("refuses a caller without a session, and a paired station before a PIN sign-in, and never asks OneMap for them", async () => {
    const m = fakeOneMap();
    setAddressLookupForTests(m.lookup);
    expect((await search(undefined, "harbour")).status).toBe(401);
    expect((await search("not-a-token", "harbour")).status).toBe(401);
    expect((await search(w.stationToken, "harbour")).status).toBe(403);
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
    const lookup: AddressLookup = { enabled: true, status: () => ({ status: "ok", failed_at: null }), search: async () => [] };
    setAddressLookupForTests(lookup);
    for (let i = 0; i < 60; i++) expect((await search(w.m.admin.token, `query ${i}`)).status).toBe(200);
    const limited = await search(w.m.admin.token, "one more");
    expect(limited.status).toBe(429);
    // Another session has its own allowance.
    expect((await search(w.m.manager.token, "one more")).status).toBe(200);
  }, 30_000);

  it("passes the caller's merchant to the lookup, for its per-merchant limit", async () => {
    const merchants: (string | undefined)[] = [];
    setAddressLookupForTests({ enabled: true, status: () => ({ status: "ok", failed_at: null }), search: async (_q, o) => (merchants.push(o?.merchantId), []) });
    await search(w.pins.server, "harbour");
    expect(merchants).toEqual([w.m.merchantId]);
  });

  it("refuses guests and agents, and never asks OneMap for them", async () => {
    const m = fakeOneMap();
    setAddressLookupForTests(m.lookup);
    const t = w.m.admin.token;
    const ids = { link: randomUUID(), area: randomUUID(), table: randomUUID() };
    await call("POST", "/v1/channel-links", { token: t, body: { id: ids.link, channel: "scan_to_order", outlet_id: w.m.outletId, brand_id: w.m.brandId, menu_id: w.ids.menu } });
    await call("POST", "/v1/areas", { token: t, body: { id: ids.area, outlet_id: w.m.outletId, name: "Main" } });
    await call("POST", "/v1/tables", { token: t, body: { id: ids.table, outlet_id: w.m.outletId, area_id: ids.area, name: "12" } });
    const url = (await call<{ data: { url: string } }>("POST", `/v1/tables/${ids.table}/qr/rotate`, { token: t, body: {} })).body.data.url;
    const guest = await call<{ data: { guest_token: string } }>("POST", "/v1/guest/sessions", { body: { token: url.split("/t/")[1], device_id: "device-address-1" }, idempotencyKey: null });
    expect(guest.status, JSON.stringify(guest.body)).toBe(201);
    const identity = await call<{ data: { credential: string } }>("POST", "/v1/agent-identities", { token: t, body: { name: "Till assistant", role: "admin", toolsets: ["pos.order", "pos.read"], risk_ceiling: "T2" } });
    expect(identity.status, JSON.stringify(identity.body)).toBe(201);
    const agent = await call<{ data: { agent_token: string } }>("POST", "/v1/agent-sessions", { body: { credential: identity.body.data.credential }, idempotencyKey: null });
    expect(agent.status, JSON.stringify(agent.body)).toBe(201);
    for (const token of [guest.body.data.guest_token, agent.body.data.agent_token]) {
      const r = await search(token, "harbour");
      expect(r.status, JSON.stringify(r.body)).toBe(403);
    }
    expect(m.fetch).not.toHaveBeenCalled();
  });

  it("keeps OneMap's suggestions in the address book, and answers from it when OneMap is down", async () => {
    await db.sql`delete from address_book`;
    const up = fakeOneMap({ book: dbAddressBook });
    setAddressLookupForTests(up.lookup);
    expect((await search(w.m.admin.token, "harbour")).body.data.map((s) => s.label)).toEqual([HARBOUR.label]);
    // Saved after the answer.
    await vi.waitFor(async () => expect(await db.sql`select 1 from address_book`).toHaveLength(1));
    const saved = await db.sql`select postal_code, block, road, building, label, lat, lng, first_seen_at, last_seen_at from address_book`;
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ postal_code: "018956", block: "10", road: "HARBOUR AVENUE", building: "HARBOUR VIEW TOWER", label: HARBOUR.label, lat: 1.2838, lng: 103.8591 });
    // Seen again: still one row, its last sighting moved on.
    const later = fakeOneMap({ book: dbAddressBook });
    setAddressLookupForTests(later.lookup);
    await search(w.m.admin.token, "harbour avenue");
    await vi.waitFor(async () => expect((await db.sql<{ moved: boolean }[]>`select last_seen_at > first_seen_at as moved from address_book`).map((r) => r.moved)).toEqual([true]));
    // OneMap down: the book answers by postal prefix and by label, any case; wildcards are text.
    const down = fakeOneMap({ book: dbAddressBook, search: () => json(503, {}) });
    setAddressLookupForTests(down.lookup);
    expect((await search(w.m.admin.token, "0189")).body.data).toEqual([HARBOUR]);
    expect((await search(w.m.admin.token, "harbour view")).body.data).toEqual([HARBOUR]);
    expect((await search(w.m.admin.token, "har%our")).body.data).toEqual([]);
    expect((await search(w.m.admin.token, "orchard")).body.data).toEqual([]);
  });

  it("saves the same addresses from searches at once, in any order, without a deadlock", async () => {
    await db.sql`delete from address_book`;
    const rows = Array.from({ length: 6 }, (_, i) => ({ ...HARBOUR, label: `${i + 1} HARBOUR AVENUE, Singapore 018956`, block: String(i + 1) }));
    await dbAddressBook.save(rows);
    const results = await Promise.allSettled(Array.from({ length: 20 }, (_, i) => dbAddressBook.save(i % 2 ? rows : [...rows].reverse())));
    expect(results.filter((r) => r.status === "rejected").map((r) => String((r as PromiseRejectedResult).reason))).toEqual([]);
    expect(await db.sql`select 1 from address_book`).toHaveLength(6);
  });

  it("keeps the address book from every request role: only the server, as owner, reads and writes it", async () => {
    const rows = await db.sql<{ rowsecurity: boolean; policies: number }[]>`select t.rowsecurity, (select count(*)::int from pg_policies p where p.tablename = 'address_book') as policies from pg_tables t where t.tablename = 'address_book'`;
    expect(rows[0]).toEqual({ rowsecurity: true, policies: 0 });
    for (const role of ["app_authenticated", "app_guest", "app_relay", "app_agent"]) {
      const [g] = await db.sql<{ select: boolean; insert: boolean }[]>`select has_table_privilege(${role}, 'address_book', 'select') as select, has_table_privilege(${role}, 'address_book', 'insert') as insert`;
      expect(g, role).toEqual({ select: false, insert: false });
    }
    await expect(db.sql`insert into address_book (postal_code, label) values ('12345', 'x')`, "a postal code is six digits").rejects.toThrow(/address_book_postal_code_format/);
  });

  it("health says whether address lookup is off, ok or failing, without asking OneMap or failing the check", async () => {
    const health = () => call<{ ok: boolean; address_lookup: { status: string; failed_at: string | null } }>("GET", "/health");
    const off = await health();
    expect(off.body.ok).toBe(true);
    expect(off.body.address_lookup).toEqual({ status: "off", failed_at: null });
    const m = fakeOneMap({ signIn: () => json(401, { message: "Unauthorized" }) });
    setAddressLookupForTests(m.lookup);
    expect((await health()).body.address_lookup).toEqual({ status: "ok", failed_at: null });
    await search(w.m.admin.token, "harbour");
    const failing = await health();
    expect(failing.status).toBe(200);
    expect(failing.body.ok).toBe(true);
    expect(failing.body.address_lookup).toEqual({ status: "failing", failed_at: new Date(T0).toISOString() });
    expect(JSON.stringify(failing.body)).not.toMatch(/onemap-account|onemap-password|token-|Unauthorized/);
    expect(m.calls.signIn).toBe(1);
  });
});
