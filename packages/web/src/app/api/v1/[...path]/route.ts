import { cookies } from "next/headers";
import type { NextRequest } from "next/server";
import { API_URL } from "@/lib/api.server";
import { DEFAULT_TIMEOUT_MS } from "@/lib/api";
import { SESSION_COOKIE } from "@/lib/cookies";
import { forwardedRequestHeaders, relayedResponse } from "@/lib/api-proxy";

export const dynamic = "force-dynamic";

/**
 * Same-origin proxy for client components: /api/v1/* -> ${API_URL}/v1/*.
 * Adds the bearer token from the session cookie and passes the body, query,
 * Idempotency-Key and status through untouched. The body is sent whole, so the
 * register is always told its length (a photo's PUT needs it).
 */
async function proxy(request: NextRequest, context: { params: Promise<{ path: string[] }> }): Promise<Response> {
  const { path } = await context.params;
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) {
    return Response.json({ code: "unauthenticated", message: "Your session has ended", remedy: "Sign in again." }, { status: 401 });
  }

  const url = new URL(`${API_URL}/v1/${path.map(encodeURIComponent).join("/")}`);
  url.search = request.nextUrl.search;

  const headers = forwardedRequestHeaders(request.headers);
  headers.set("authorization", `Bearer ${token}`);
  // The back office's own address: without WEB_APP_URL (development), invite and reset links are made for it.
  const host = request.headers.get("host");
  if (host) headers.set("x-forwarded-host", host);
  headers.set("x-forwarded-proto", request.nextUrl.protocol.replace(/:$/, ""));

  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  const body = hasBody ? await request.arrayBuffer() : undefined;

  let upstream: Response;
  try {
    upstream = await fetch(url, { method: request.method, headers, body, cache: "no-store", signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS) });
  } catch {
    return Response.json(
      { code: "unavailable", message: "The register could not be reached", remedy: "Check that the API is running and try again." },
      { status: 503 },
    );
  }

  return relayedResponse(upstream);
}

export { proxy as GET, proxy as POST, proxy as PATCH, proxy as PUT, proxy as DELETE };
