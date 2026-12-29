/** Cookie names shared by the route handlers, the middleware and the server helpers. */
export const SESSION_COOKIE = "sail_session";
export const THEME_COOKIE = "sail_theme";
export const SCOPE_COOKIE = "sail_scope";

/** The back office's theme: Light ("day", the default), Dark ("service"), or "system", which follows the device. */
export type Theme = "day" | "service" | "system";
export type Scope = { brandId: string | null; outletId: string | null };

export const EMPTY_SCOPE: Scope = { brandId: null, outletId: null };

export function parseTheme(value: string | undefined): Theme {
  return value === "service" || value === "system" ? value : "day";
}

export function parseScope(value: string | undefined): Scope {
  if (!value) return EMPTY_SCOPE;
  try {
    const parsed = JSON.parse(value) as Partial<Record<keyof Scope, unknown>>;
    return {
      brandId: typeof parsed.brandId === "string" ? parsed.brandId : null,
      outletId: typeof parsed.outletId === "string" ? parsed.outletId : null,
    };
  } catch {
    return EMPTY_SCOPE;
  }
}

/**
 * When the remembered scope was chosen (`choiceStamp`, in milliseconds), or 0 when the cookie does not say: one set at
 * sign-in, or before choices were timed.
 */
export function parseScopeChosenAt(value: string | undefined): number {
  if (!value) return 0;
  try {
    const at = (JSON.parse(value) as { at?: unknown }).at;
    return typeof at === "number" && Number.isFinite(at) ? at : 0;
  } catch {
    return 0;
  }
}

/**
 * The scope a page works in, from what the browser remembered and what the register has now.
 * There is always one brand: the remembered one, or (nothing remembered, or a brand since archived or out of this
 * person's reach) the merchant's only brand, or its first by name. A brand is in reach when it is live and owns at
 * least one of the outlets this person can see; a merchant with no outlet yet falls back to its live brands. Someone
 * who sees every outlet (`seesEveryOutlet`) also reaches a live brand with no outlet at all, such as one just added,
 * so its menus and products can be worked on before its first outlet. The
 * outlet is one of that brand's, or none, which reads "All outlets of <brand>". `brandId` is null only for a merchant
 * with no brand at all.
 */
export function resolveScope(remembered: Scope, brands: { id: string; name: string; archived?: boolean }[], outlets: { id: string; brand_id: string; archived?: boolean }[], seesEveryOutlet = false): Scope {
  const live = brands.filter((b) => !b.archived).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const owning = new Set(outlets.map((o) => o.brand_id));
  const reach = outlets.length ? live.filter((b) => owning.has(b.id)) : live;
  // A chosen brand with no outlet at all stays chosen; with nothing chosen, the scope starts on one that has outlets.
  const brand = (seesEveryOutlet ? live : reach).find((b) => b.id === remembered.brandId) ?? reach[0] ?? null;
  if (!brand) return EMPTY_SCOPE;
  const outlet = outlets.find((o) => o.id === remembered.outletId && o.brand_id === brand.id && !o.archived) ?? null;
  return { brandId: brand.id, outletId: outlet?.id ?? null };
}

/**
 * The scope to open a fresh sign-in on: the one this person last chose, as the register keeps it (auth.remember_scope),
 * in any browser. Null when the register has none for them, and the browser's own memory stands. Whatever it is, the
 * page still checks it against what the person can see now (`resolveScope`): an outlet archived since, or out of their
 * reach, falls back to the brand's outlets or another brand.
 */
export function signInScope(lastScope: { brand_id: string | null; outlet_id: string | null } | null | undefined): Scope | null {
  if (!lastScope?.brand_id) return null;
  return { brandId: lastScope.brand_id, outletId: lastScope.outlet_id ?? null };
}

/**
 * What to remember when an outlet is added while nothing is remembered: the outlet the per-outlet pages were showing
 * (the brand's first live outlet), so they stay on it instead of moving to the new, empty outlet. Null when there is
 * nothing to keep: an outlet already remembered, the new outlet on another brand, or no outlet before it.
 */
export function keepShownOutlet(scope: Scope, before: { id: string; brand_id: string; archived?: boolean }[], added: { brand_id: string }): Scope | null {
  if (scope.outletId || !scope.brandId || added.brand_id !== scope.brandId) return null;
  const shown = before.find((o) => o.brand_id === scope.brandId && !o.archived);
  return shown ? { brandId: scope.brandId, outletId: shown.id } : null;
}

/** Twelve hours: the lifetime of a back-office session from the register. External-provider tokens are shorter; a 401 sends the user back to sign in. */
export const SESSION_MAX_AGE_SECONDS = 12 * 60 * 60;
export const PREFS_MAX_AGE_SECONDS = 365 * 24 * 60 * 60;

/** A request header the middleware sets to the page's path (read by the refusal page). */
export const PATH_HEADER = "x-sail-path";
/** A request header the middleware sets to a link's `?outlet=` (read by `getScope`). */
export const LINK_OUTLET_HEADER = "x-sail-link-outlet";

/**
 * A link that names an outlet of a brand other than the one in scope (a shared report, say) takes the scope to that
 * outlet and its brand, when the person can see the outlet and its brand is live. Otherwise the scope stands and the
 * link's outlet is ignored. An outlet of the brand already in scope is left to the page, as before.
 */
export function followLink(scope: Scope, linkOutletId: string | null, brands: { id: string; archived?: boolean }[], outlets: { id: string; brand_id: string; archived?: boolean }[]): Scope {
  const outlet = outlets.find((o) => o.id === linkOutletId && !o.archived);
  if (!outlet || outlet.brand_id === scope.brandId || !brands.some((b) => b.id === outlet.brand_id && !b.archived)) return scope;
  return { brandId: outlet.brand_id, outletId: outlet.id };
}

type CookieJar = { set: (name: string, value: string, options: { httpOnly: boolean; sameSite: "lax"; secure: boolean; path: string; maxAge: number }) => unknown };

/**
 * Sign-out: the session cookie goes, and so does the remembered scope, so the next person on this browser does not open
 * on the last one's outlet (their own sign-in brings back theirs from the register). The theme is the browser's and stays.
 */
export function clearSignedOutCookies(jar: CookieJar) {
  const gone = { httpOnly: true, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production", path: "/", maxAge: 0 };
  jar.set(SESSION_COOKIE, "", gone);
  jar.set(SCOPE_COOKIE, "", gone);
}

/** Whether a scope differs from the one last remembered: by brand and outlet, not by which copy of it a page holds. */
export function scopeChanged(last: Scope | null, next: Scope): boolean {
  return !last || last.brandId !== next.brandId || last.outletId !== next.outletId;
}
