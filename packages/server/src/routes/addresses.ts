import type { OpenAPIHono } from "@hono/zod-openapi";
import { registerOperations } from "@sail/shared";
import type { AppEnv } from "../lib/context.js";
import { dataResponse, defineOp, errorResponses, jsonResponse, z } from "../lib/openapi.js";
import { ADDRESS_QUERY_MIN, addressLookup, ONEMAP_SEARCHES_PER_MERCHANT, ONEMAP_SEARCHES_PER_SERVER } from "../services/addresses.js";
import { enforceLimit } from "../services/guest.js";

registerOperations({
  "addresses.search": {
    op: "addresses.search",
    summary: "Suggest Singapore addresses",
    description: `Up to 8 Singapore addresses matching the text, from OneMap, for an address field to suggest as someone types. The text is sent to OneMap. A full 6-digit postal code already seen is answered from the server's address book without asking OneMap, and the book also answers whenever OneMap cannot (not signed in, failing, slow, or past the server's limits of ${ONEMAP_SEARCHES_PER_MERCHANT[0]} OneMap searches a minute per merchant and ${ONEMAP_SEARCHES_PER_SERVER[0]} in all). Answers an empty list when address lookup is off (the merchant's \`address_lookup\` is false), for text under ${ADDRESS_QUERY_MIN} characters, and when neither has an answer. At most 60 calls a minute per session.`,
    tier: "T0",
    minRole: null,
    overrideAllowed: false,
    reasonRequired: false,
    dryRun: false,
    principals: ["staff", "station"],
    emits: [],
    mcp: { expose: false, toolsets: [] },
  },
});

const SuggestionSchema = z.object({
  /** The address as the field fills it in: block road, building, Singapore postal code. */
  label: z.string(),
  postal_code: z.string().nullable(),
  block: z.string().nullable(),
  road: z.string().nullable(),
  building: z.string().nullable(),
  lat: z.number().nullable(),
  lng: z.number().nullable(),
});

/** Calls a minute, per staff or station session. */
export const ADDRESS_SEARCH_RATE = [60, 60_000] as const;

export function addressRoutes(app: OpenAPIHono<AppEnv>) {
  // Runs outside the request transaction (SHORT_TX_ROUTES): waiting on OneMap must not hold a register slot.
  defineOp(app, { op: "addresses.search", method: "get", path: "/v1/addresses/search", tags: ["addresses"], request: { query: z.object({ q: z.string().max(200) }) }, responses: { 200: jsonResponse(dataResponse(z.array(SuggestionSchema))), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const { q } = c.req.valid("query");
    const lookup = addressLookup();
    if (!lookup.enabled || q.trim().length < ADDRESS_QUERY_MIN) return c.json({ data: [] }, 200);
    const session = p.type === "staff" ? (p.sessionId ?? p.backofficeSessionId ?? p.id) : p.type === "station" ? p.stationId : p.id;
    await enforceLimit(p.merchantId, `address:${session}`, ADDRESS_SEARCH_RATE, "address searches");
    return c.json({ data: await lookup.search(q, { merchantId: p.merchantId }) }, 200);
  });
}
