import { ApiError } from "./api";

/**
 * The answer of POST /api/prefs when the register did not take the scope: its own error when it answered (a scope out
 * of reach), else a plain 503 (not reached, or anything else), never an unhandled 500. The browser keeps the scope.
 */
export function prefsErrorResponse(e: unknown): Response {
  if (e instanceof ApiError) return Response.json({ code: e.code, message: e.message, remedy: e.remedy }, { status: e.status || 503 });
  return Response.json({ code: "unavailable", message: "Your brand and outlet choice was not saved for your next sign-in", remedy: "Try again." }, { status: 503 });
}
