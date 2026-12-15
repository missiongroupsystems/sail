import { config } from "../config.js";
import { logger } from "../logger.js";

/**
 * Address suggestions for Singapore addresses from OneMap, the Singapore government's address service. The server
 * holds the OneMap account and its token; a client only ever sees the suggestions. Any failure (no account, OneMap
 * down, slow or answering an error) gives no suggestions, so the address field stays a plain text field.
 */
export type AddressSuggestion = { label: string; postal_code: string | null; block: string | null; road: string | null; building: string | null; lat: number | null; lng: number | null };

export const ADDRESS_QUERY_MIN = 3;
export const ADDRESS_SUGGESTIONS_MAX = 8;
const ONEMAP = "https://www.onemap.gov.sg";
const TIMEOUT_MS = 3_000;
/** A token is renewed this long before it expires (OneMap's last 3 days). */
const RENEW_BEFORE_MS = 60 * 60_000;
const CACHE_MS = 5 * 60_000;
const CACHE_MAX = 500;
/** At most one warning a minute while OneMap keeps failing. */
const WARN_EVERY_MS = 60_000;

type Fetch = (url: string, init: RequestInit) => Promise<Response>;
type Options = { email?: string; password?: string; fetch?: Fetch; now?: () => number; warn?: (msg: string) => void };

export type AddressLookup = { enabled: boolean; search(q: string): Promise<AddressSuggestion[]> };

/** OneMap writes "NIL" for a part an address does not have. */
const part = (v: unknown): string | null => {
  const s = typeof v === "string" ? v.trim() : "";
  return s && s.toUpperCase() !== "NIL" ? s : null;
};
const coord = (v: unknown): number | null => {
  const n = Number(v);
  return v != null && v !== "" && Number.isFinite(n) ? n : null;
};

/** "Block road, building, Singapore postal", leaving out the parts an address does not have. */
export function addressLabel(a: Pick<AddressSuggestion, "block" | "road" | "building" | "postal_code">): string {
  const street = [a.block, a.road].filter(Boolean).join(" ");
  return [street, a.building, a.postal_code ? `Singapore ${a.postal_code}` : null].filter(Boolean).join(", ");
}

class Unauthorised extends Error {}

export function createAddressLookup(opts: Options): AddressLookup {
  const { email, password } = opts;
  const doFetch: Fetch = opts.fetch ?? ((url, init) => fetch(url, init));
  const now = opts.now ?? Date.now;
  let lastWarn = -Infinity;
  const warn = (msg: string) => {
    if (now() - lastWarn < WARN_EVERY_MS) return;
    lastWarn = now();
    (opts.warn ?? ((m) => logger.warn(m)))(msg);
  };
  if (!email || !password) {
    if (email || password) warn("address lookup is off: set both ONEMAP_EMAIL and ONEMAP_PASSWORD");
    return { enabled: false, search: async () => [] };
  }

  let token: { value: string; expiresAt: number } | null = null;
  let renewing: Promise<string> | null = null;
  const cache = new Map<string, { at: number; results: AddressSuggestion[] }>();

  /** One renewal at a time: concurrent searches wait for the same one. */
  function renew(): Promise<string> {
    renewing ??= (async () => {
      const res = await doFetch(`${ONEMAP}/api/auth/post/getToken`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password }), signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!res.ok) throw new Error(`OneMap sign-in answered ${res.status}`);
      const body = (await res.json()) as { access_token?: unknown; expiry_timestamp?: unknown };
      if (typeof body.access_token !== "string" || !body.access_token) throw new Error("OneMap sign-in answered no token");
      const expiry = Number(body.expiry_timestamp) * 1000;
      token = { value: body.access_token, expiresAt: Number.isFinite(expiry) && expiry > 0 ? expiry : now() + 3 * 24 * 3_600_000 };
      return token.value;
    })().finally(() => {
      renewing = null;
    });
    return renewing;
  }
  const currentToken = (): Promise<string> => (token && token.expiresAt - now() > RENEW_BEFORE_MS ? Promise.resolve(token.value) : renew());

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

  return {
    enabled: true,
    async search(raw) {
      const q = raw.trim().replace(/\s+/g, " ");
      if (q.length < ADDRESS_QUERY_MIN) return [];
      const key = q.toLowerCase();
      const hit = cache.get(key);
      if (hit && now() - hit.at < CACHE_MS) return hit.results;
      try {
        let results: AddressSuggestion[];
        const used = await currentToken();
        try {
          results = await query(q, used);
        } catch (e) {
          if (!(e instanceof Unauthorised)) throw e;
          // A token OneMap no longer accepts: renew it once (unless another search already has) and ask again.
          const t: { value: string } | null = token;
          results = await query(q, t && t.value !== used ? t.value : await renew());
        }
        cache.delete(key);
        cache.set(key, { at: now(), results });
        if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
        return results;
      } catch (e) {
        // Only the kind of failure: never the query, the account or the token.
        const reason = e instanceof Unauthorised ? "OneMap refused the token" : e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError") ? "OneMap did not answer in time" : e instanceof Error && e.message.startsWith("OneMap") ? e.message : "OneMap could not be reached";
        warn(`address lookup unavailable: ${reason}`);
        return [];
      }
    },
  };
}

let lookup: AddressLookup | null = null;

/** The server's address lookup, built from ONEMAP_EMAIL and ONEMAP_PASSWORD on first use. */
export function addressLookup(): AddressLookup {
  lookup ??= createAddressLookup({ email: config().ONEMAP_EMAIL, password: config().ONEMAP_PASSWORD });
  return lookup;
}

/** Tests inject a lookup with OneMap mocked, or null to build it again from the configuration. */
export function setAddressLookupForTests(l: AddressLookup | null) {
  lookup = l;
}
