import { config } from "../config.js";
import { withOwnTransaction } from "../db/client.js";
import { logger } from "../logger.js";

/**
 * Address suggestions for Singapore addresses from OneMap, the Singapore government's address service. The server
 * holds the OneMap account and its token; a client only ever sees the suggestions. Only the first line of the text is
 * sent. Every address OneMap suggests is kept in the address book (table address_book), which answers a full postal
 * code by itself while its addresses were seen in the last 30 days, and stands in whenever OneMap cannot answer (not
 * signed in, refusing the account, down, slow or over a limit below). Any failure answers no suggestions, or the
 * book's, so the address field stays a plain text field.
 */
export type AddressSuggestion = { label: string; postal_code: string | null; block: string | null; road: string | null; building: string | null; lat: number | null; lng: number | null };

export const ADDRESS_QUERY_MIN = 3;
export const ADDRESS_SUGGESTIONS_MAX = 8;
const ONEMAP = "https://www.onemap.gov.sg";
const TIMEOUT_MS = 3_000;
/**
 * A token is used until this close to its expiry (OneMap's last 3 days), for clock skew. Signing in again earlier is
 * pointless: OneMap answers the same token with the same expiry until it has expired.
 */
const EXPIRY_MARGIN_MS = 10_000;
/** After a failed sign-in, no other for 1 minute, doubling with each failure to 15 minutes; a search that works resets it. */
const SIGN_IN_BACKOFF_MS = 60_000;
const SIGN_IN_BACKOFF_MAX_MS = 15 * 60_000;
/**
 * After any sign-in, no other for 1 minute whatever the expiry says (a server clock ahead of OneMap's), and its token
 * is used meanwhile. A refusal of that token counts as a failed sign-in (an account OneMap issues tokens to, then
 * refuses).
 */
const SIGN_IN_GAP_MS = 60_000;
/** A full postal code is answered from the book alone while its addresses were seen this recently. */
const BOOK_FRESH_MS = 30 * 24 * 3_600_000;
/**
 * Searches sent to OneMap (one account serves every merchant), per API process: at most 60 a minute for one merchant
 * and 120 a minute in all. Answers from the cache or the address book do not count. Past either, the address book
 * answers alone.
 */
export const ONEMAP_SEARCHES_PER_MERCHANT = [60, 60_000] as const;
export const ONEMAP_SEARCHES_PER_SERVER = [120, 60_000] as const;
const CACHE_MS = 5 * 60_000;
const CACHE_MAX = 500;
/** At most one warning a minute while OneMap keeps failing. */
const WARN_EVERY_MS = 60_000;

type Fetch = (url: string, init: RequestInit) => Promise<Response>;
type Window = readonly [number, number];

/** The address book's reads and writes (the database's by default; tests pass their own). */
export type AddressBook = {
  /** Up to `limit` addresses: postal codes starting with the digits, or labels containing the text, any case; with `seenWithinMs`, only those seen that recently. */
  find(q: string, limit: number, seenWithinMs?: number): Promise<AddressSuggestion[]>;
  save(found: AddressSuggestion[]): Promise<void>;
};
type Options = { email?: string; password?: string; fetch?: Fetch; now?: () => number; warn?: (msg: string) => void; book?: AddressBook; limits?: { merchant: Window; server: Window } };

/** "ok": nothing has failed since the last search that worked (or since start); "failing": the last sign-in or search failed. */
export type AddressLookupStatus = { status: "off" | "ok" | "failing"; failed_at: string | null };
export type AddressLookup = { enabled: boolean; search(q: string, opts?: { merchantId?: string }): Promise<AddressSuggestion[]>; status(): AddressLookupStatus };

/** OneMap writes "NIL" for a part an address does not have. */
const part = (v: unknown): string | null => {
  const s = typeof v === "string" ? v.trim() : "";
  return s && s.toUpperCase() !== "NIL" ? s : null;
};
const coord = (v: unknown): number | null => {
  const n = Number(v);
  return v != null && v !== "" && Number.isFinite(n) ? n : null;
};
const POSTAL = /^\d{6}$/;

/** "Block road, building, Singapore postal", leaving out the parts an address does not have. */
export function addressLabel(a: Pick<AddressSuggestion, "block" | "road" | "building" | "postal_code">): string {
  const street = [a.block, a.road].filter(Boolean).join(" ");
  return [street, a.building, a.postal_code ? `Singapore ${a.postal_code}` : null].filter(Boolean).join(", ");
}

/** The database's address book. Only the server touches it, as the connection owner (migration 0077). */
export const dbAddressBook: AddressBook = {
  async find(q, limit, seenWithinMs) {
    const digits = /^\d+$/.test(q);
    const pattern = `${digits ? "" : "%"}${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const rows = await withOwnTransaction(
      (sql) => sql<AddressSuggestion[]>`
        select label, postal_code, block, road, building, lat, lng from address_book
        where ${digits ? sql`postal_code like ${pattern}` : sql`label ilike ${pattern}`} ${seenWithinMs == null ? sql`` : sql`and last_seen_at >= now() - make_interval(secs => ${seenWithinMs / 1000})`}
        order by label limit ${limit}`,
    );
    return [...rows];
  },
  async save(found) {
    // Always in the same order, so two saves of the same rows lock them in the same order (no deadlock).
    const rows = found
      .filter((a) => a.postal_code && POSTAL.test(a.postal_code))
      .map((a) => ({ postal_code: a.postal_code!, label: a.label, block: a.block, road: a.road, building: a.building, lat: a.lat, lng: a.lng }))
      .sort((a, b) => (a.postal_code === b.postal_code ? (a.label < b.label ? -1 : a.label > b.label ? 1 : 0) : a.postal_code < b.postal_code ? -1 : 1));
    if (!rows.length) return;
    await withOwnTransaction(
      (sql) => sql`
        insert into address_book ${sql(rows)}
        on conflict (postal_code, label) do update set block = excluded.block, road = excluded.road, building = excluded.building, lat = excluded.lat, lng = excluded.lng, last_seen_at = now()`,
    );
  },
};

class Unauthorised extends Error {}
/** OneMap is not asked: no token and a sign-in is backing off, or a limit is reached. Not a OneMap failure. */
class NotAsked extends Error {}

/** Sliding windows over the calls sent, in memory. */
function windows(now: () => number) {
  const hits = new Map<string, number[]>();
  const recent = (key: string, ms: number) => {
    const kept = (hits.get(key) ?? []).filter((t) => now() - t < ms);
    if (kept.length) hits.set(key, kept);
    else hits.delete(key);
    return kept;
  };
  /** Records a call under every key when each is below its limit; otherwise records nothing and answers false. */
  return (limits: [string, Window][]) => {
    if (limits.some(([key, [max, ms]]) => recent(key, ms).length >= max)) return false;
    for (const [key] of limits) hits.set(key, [...(hits.get(key) ?? []), now()]);
    return true;
  };
}

export function createAddressLookup(opts: Options): AddressLookup {
  const { email, password, book } = opts;
  const doFetch: Fetch = opts.fetch ?? ((url, init) => fetch(url, init));
  const now = opts.now ?? Date.now;
  const limits = opts.limits ?? { merchant: ONEMAP_SEARCHES_PER_MERCHANT, server: ONEMAP_SEARCHES_PER_SERVER };
  let lastWarn = -Infinity;
  const warn = (msg: string) => {
    if (now() - lastWarn < WARN_EVERY_MS) return;
    lastWarn = now();
    (opts.warn ?? ((m) => logger.warn(m)))(msg);
  };
  if (!email || !password) {
    if (email || password) warn("address lookup is off: set both ONEMAP_EMAIL and ONEMAP_PASSWORD");
    return { enabled: false, search: async () => [], status: () => ({ status: "off", failed_at: null }) };
  }

  let failedAt: number | null = null;
  const worked = () => void (failedAt = null);
  const failed = () => void (failedAt = now());
  /** `renewAt`: when to sign in again; the expiry less the margin, or the expiry itself once a sign-in gave the same one. */
  let token: { value: string; expiresAt: number; renewAt: number; at: number } | null = null;
  let signedInAt = -Infinity;
  let renewing: Promise<string> | null = null;
  let backoff = { until: -Infinity, ms: SIGN_IN_BACKOFF_MS };
  const cache = new Map<string, { at: number; results: AddressSuggestion[] }>();
  const take = windows(now);

  const holdOff = () => {
    backoff = { until: now() + backoff.ms, ms: Math.min(backoff.ms * 2, SIGN_IN_BACKOFF_MAX_MS) };
    failed();
  };
  const maySignIn = () => now() >= backoff.until && now() - signedInAt >= SIGN_IN_GAP_MS;
  /** One sign-in at a time: concurrent searches wait for the same one. A failure holds off the next (backoff). */
  function renew(): Promise<string> {
    if (renewing) return renewing;
    if (!maySignIn()) return Promise.reject(new NotAsked());
    signedInAt = now();
    renewing = (async () => {
      try {
        const res = await doFetch(`${ONEMAP}/api/auth/post/getToken`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password }), signal: AbortSignal.timeout(TIMEOUT_MS) });
        if (!res.ok) throw new Error(`OneMap sign-in answered ${res.status}`);
        const body = (await res.json()) as { access_token?: unknown; expiry_timestamp?: unknown };
        if (typeof body.access_token !== "string" || !body.access_token) throw new Error("OneMap sign-in answered no token");
        const expiry = Number(body.expiry_timestamp) * 1000;
        const expiresAt = Number.isFinite(expiry) && expiry > 0 ? expiry : now() + 3 * 24 * 3_600_000;
        token = { value: body.access_token, expiresAt, renewAt: expiresAt === token?.expiresAt ? expiresAt : expiresAt - EXPIRY_MARGIN_MS, at: now() };
        return token.value;
      } catch (e) {
        holdOff();
        throw e;
      }
    })().finally(() => {
      renewing = null;
    });
    return renewing;
  }
  /** A token from a sign-in under a minute ago: used whatever its expiry says. */
  const fresh = (t: { at: number }) => now() - t.at < SIGN_IN_GAP_MS;
  const usable = () => token != null && (now() < token.renewAt || fresh(token));
  const currentToken = (): Promise<string> => (usable() ? Promise.resolve(token!.value) : renew());
  /** OneMap refused `used`: if it came from a sign-in under a minute ago, that sign-in failed (the token goes, the back-off holds). */
  const refused = (used: string) => {
    if (token?.value !== used || !fresh(token)) return false;
    token = null;
    holdOff();
    return true;
  };

  async function query(q: string, auth: string): Promise<AddressSuggestion[]> {
    const url = `${ONEMAP}/api/common/elastic/search?searchVal=${encodeURIComponent(q)}&returnGeom=Y&getAddrDetails=Y&pageNum=1`;
    const res = await doFetch(url, { headers: { Authorization: auth }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (res.status === 401) throw new Unauthorised();
    if (!res.ok) throw new Error(`OneMap search answered ${res.status}`);
    const body = (await res.json()) as { results?: unknown };
    const rows = Array.isArray(body.results) ? (body.results as Record<string, unknown>[]) : [];
    const seen = new Set<string>();
    const out: AddressSuggestion[] = [];
    for (const r of rows) {
      const a = { block: part(r.BLK_NO), road: part(r.ROAD_NAME), building: part(r.BUILDING), postal_code: part(r.POSTAL) };
      const label = addressLabel(a) || part(r.ADDRESS) || part(r.SEARCHVAL);
      if (!label || seen.has(label)) continue;
      seen.add(label);
      out.push({ label, ...a, lat: coord(r.LATITUDE), lng: coord(r.LONGITUDE) });
      if (out.length === ADDRESS_SUGGESTIONS_MAX) break;
    }
    return out;
  }

  /** The book never fails a search: a read or write that fails is a warning. */
  const fromBook = async (q: string, seenWithinMs?: number) => {
    try {
      return book ? await book.find(q, ADDRESS_SUGGESTIONS_MAX, seenWithinMs) : [];
    } catch {
      warn("address book unavailable");
      return [];
    }
  };

  return {
    enabled: true,
    status: () => (failedAt == null ? { status: "ok", failed_at: null } : { status: "failing", failed_at: new Date(failedAt).toISOString() }),
    async search(raw, { merchantId } = {}) {
      // Only the first line: a second is usually a note for the rider, never sent to OneMap.
      const q = (raw.trim().split(/[\r\n]/)[0] ?? "").trim().replace(/\s+/g, " ");
      if (q.length < ADDRESS_QUERY_MIN) return [];
      const key = q.toLowerCase();
      const hit = cache.get(key);
      if (hit && now() - hit.at < CACHE_MS) return hit.results;
      if (POSTAL.test(q)) {
        const known = await fromBook(q, BOOK_FRESH_MS);
        if (known.length) return known;
      }
      try {
        // Nothing is sent while a sign-in is backing off with no token to use, so that time takes no share of a limit.
        if ((!usable() && !maySignIn() && !renewing) || !take([["server", limits.server], ...(merchantId ? [[`merchant:${merchantId}`, limits.merchant] as [string, Window]] : [])])) throw new NotAsked();
        let results: AddressSuggestion[];
        const used = await currentToken();
        try {
          results = await query(q, used);
        } catch (e) {
          if (!(e instanceof Unauthorised) || refused(used)) throw e;
          // A token OneMap no longer accepts: sign in once (unless another search already has) and ask again.
          const t: typeof token = token;
          const next = t && t.value !== used ? t.value : await renew();
          results = await query(q, next).catch((again: unknown) => {
            if (again instanceof Unauthorised) refused(next);
            throw again;
          });
        }
        worked();
        // A sign-in has worked only once a search with its token has: then the back-off starts again at 1 minute.
        backoff = { until: -Infinity, ms: SIGN_IN_BACKOFF_MS };
        cache.delete(key);
        cache.set(key, { at: now(), results });
        if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
        // Saved after the answer, which does not wait for it.
        if (book && results.length) void book.save(results).catch(() => warn("address book unavailable"));
        return results;
      } catch (e) {
        if (!(e instanceof NotAsked)) {
          failed();
          // Only the kind of failure: never the query, the account or the token.
          const reason = e instanceof Unauthorised ? "OneMap refused the token" : e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError") ? "OneMap did not answer in time" : e instanceof Error && e.message.startsWith("OneMap") ? e.message : "OneMap could not be reached";
          warn(`address lookup unavailable: ${reason}`);
        }
        return fromBook(q);
      }
    },
  };
}

let lookup: AddressLookup | null = null;

/** The server's address lookup, built from ONEMAP_EMAIL and ONEMAP_PASSWORD on first use, with the database's book. */
export function addressLookup(): AddressLookup {
  lookup ??= createAddressLookup({ email: config().ONEMAP_EMAIL, password: config().ONEMAP_PASSWORD, book: dbAddressBook });
  return lookup;
}

/** Tests inject a lookup with OneMap mocked, or null to build it again from the configuration. */
export function setAddressLookupForTests(l: AddressLookup | null) {
  lookup = l;
}
