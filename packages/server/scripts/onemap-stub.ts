/**
 * A stand-in for OneMap in end-to-end tests (`dev:local` with SAIL_DEV_ONEMAP_STUB=1). Address lookup starts off, as
 * it is without ONEMAP_EMAIL and ONEMAP_PASSWORD, whatever the environment holds; a spec turns it on for itself and off
 * again through a small control server on a free port (its URL is `onemap_stub` in .dev-local.json):
 *
 *   POST /on    address lookup on, answered by this stand-in   POST /off   off again
 *   GET /asked  the texts the server has asked OneMap for, oldest first
 *
 * The lookup it turns on is the server's own (sign-in, token, limits, address book), with OneMap replaced by a function
 * in this process: nothing is ever sent over the network, so no spec can reach onemap.gov.sg. It answers as OneMap
 * does: 401 {"message":"Unauthorized"} without a valid token, the same token and expiry for every sign-in until it
 * expires, "NIL" for a missing building, and three addresses on Harbour Avenue for any text.
 */
import { createServer } from "node:http";
import { createAddressLookup, dbAddressBook, setAddressLookupForTests } from "../src/services/addresses.js";

const ROWS = [
  { BLK_NO: "10", ROAD_NAME: "HARBOUR AVENUE", BUILDING: "HARBOUR VIEW TOWER", POSTAL: "018956", LATITUDE: "1.2838", LONGITUDE: "103.8591" },
  { BLK_NO: "8", ROAD_NAME: "HARBOUR AVENUE", BUILDING: "QUAYSIDE ARCADE", POSTAL: "018955", LATITUDE: "1.2836", LONGITUDE: "103.8588" },
  { BLK_NO: "2", ROAD_NAME: "HARBOUR AVENUE", BUILDING: "NIL", POSTAL: "018972", LATITUDE: "1.2829", LONGITUDE: "103.8580" },
].map((r) => ({ ...r, SEARCHVAL: r.ROAD_NAME, ADDRESS: `${r.BLK_NO} ${r.ROAD_NAME} SINGAPORE ${r.POSTAL}` }));
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export async function startOneMapStub(): Promise<{ url: string; stop: () => Promise<void> }> {
  const asked: string[] = [];
  let current: { token: string; expiresAt: number } | null = null;
  let issued = 0;
  const oneMap = async (url: string, init: RequestInit): Promise<Response> => {
    const u = new URL(url);
    if (u.pathname === "/api/auth/post/getToken") {
      if (!current || Date.now() >= current.expiresAt) current = { token: `stub-token-${++issued}`, expiresAt: Date.now() + 3 * 24 * 3_600_000 };
      return json(200, { access_token: current.token, expiry_timestamp: String(Math.floor(current.expiresAt / 1000)) });
    }
    const auth = new Headers(init.headers).get("authorization");
    if (!current || auth !== current.token || Date.now() >= current.expiresAt) return json(401, { message: "Unauthorized" });
    asked.push(u.searchParams.get("searchVal") ?? "");
    return json(200, { found: ROWS.length, totalNumPages: 1, pageNum: 1, results: ROWS });
  };
  const off = () => setAddressLookupForTests(createAddressLookup({}));
  off();
  const server = createServer((req, res) => {
    const answer = (body: unknown) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (req.method === "POST" && req.url === "/on") {
      setAddressLookupForTests(createAddressLookup({ email: "stub@example.invalid", password: "stub", fetch: oneMap, book: dbAddressBook }));
      return answer({ on: true });
    }
    if (req.method === "POST" && req.url === "/off") return off(), answer({ on: false });
    if (req.method === "GET" && req.url === "/asked") return answer(asked);
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  return { url: `http://127.0.0.1:${port}`, stop: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}
