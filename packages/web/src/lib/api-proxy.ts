/** The headers the back office's API proxy (app/api/v1/[...path]) passes each way, and the answer it relays. */

const FORWARD_REQUEST = ["content-type", "accept", "idempotency-key", "if-match", "if-none-match", "x-override-id", "x-correlation-id"];
const FORWARD_RESPONSE = ["content-type", "etag", "idempotent-replayed", "x-request-id", "cache-control"];

/** The caller's headers the register is sent: a photo's If-None-Match among them, so a copy the browser has is answered 304. */
export function forwardedRequestHeaders(from: Headers): Headers {
  const headers = new Headers();
  for (const name of FORWARD_REQUEST) {
    const value = from.get(name);
    if (value) headers.set(name, value);
  }
  return headers;
}

/** The register's answer as the caller gets it: its status (a 304 with no body) and the headers it may see. */
export function relayedResponse(upstream: Response): Response {
  const out = new Headers();
  for (const name of FORWARD_RESPONSE) {
    const value = upstream.headers.get(name);
    if (value) out.set(name, value);
  }
  return new Response(upstream.status === 304 ? null : upstream.body, { status: upstream.status, headers: out });
}
