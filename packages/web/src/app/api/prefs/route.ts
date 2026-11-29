import { cookies } from "next/headers";
import { z } from "zod";
import { ApiError, createApi, req } from "@/lib/api";
import { API_URL } from "@/lib/api.server";
import { PREFS_MAX_AGE_SECONDS, SCOPE_COOKIE, SESSION_COOKIE, THEME_COOKIE } from "@/lib/cookies";

export const dynamic = "force-dynamic";

const Prefs = z.object({
  theme: z.enum(["day", "service"]).optional(),
  scope: z.object({ brandId: z.string().nullable(), outletId: z.string().nullable() }).optional(),
});

/**
 * POST { theme?, scope? } -> remembers the Day/Service theme for this browser, and the Brand ▸ Outlet scope for this
 * browser and, on the register, for the person signed in, so their next sign-in anywhere opens on it. A scope the
 * register refuses (an outlet out of their reach) is answered with its error; this browser still shows it until the
 * page checks it again.
 */
export async function POST(request: Request): Promise<Response> {
  const parsed = Prefs.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ code: "validation", message: "Unrecognised preference" }, { status: 400 });

  const jar = await cookies();
  const base = { httpOnly: true, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production", path: "/", maxAge: PREFS_MAX_AGE_SECONDS };
  if (parsed.data.theme) jar.set(THEME_COOKIE, parsed.data.theme, base);
  const scope = parsed.data.scope;
  if (scope) jar.set(SCOPE_COOKIE, JSON.stringify(scope), base);
  const token = jar.get(SESSION_COOKIE)?.value;
  if (scope && token) {
    try {
      await req(createApi({ baseUrl: API_URL, token }).PUT("/v1/me/scope", { body: { brand_id: scope.brandId, outlet_id: scope.outletId } }));
    } catch (e) {
      if (e instanceof ApiError) return Response.json({ code: e.code, message: e.message, remedy: e.remedy }, { status: e.status || 503 });
      throw e;
    }
  }
  return Response.json({ ok: true });
}
