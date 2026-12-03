import { ApiError } from "./api";
import type { Scope } from "./cookies";

/** How the newest choice ended: saved, or refused with the answer of POST /api/prefs (`prefsErrorResponse`). */
export type SaveOutcome = { scope: Scope; ok: true } | { scope: Scope; ok: false; error: ApiError };

/**
 * Saves scope choices one at a time, the newest winning. A choice made while another is being saved waits for it, and
 * only the newest of those waiting is sent, so quick choices (A, then B, then C) end saved as C, never as a slower
 * answer for B. `settle` hears only how the newest choice ended: an earlier one's answer is out of date by then.
 */
export function scopeSaver(save: (scope: Scope) => Promise<void>, settle: (outcome: SaveOutcome) => void) {
  let waiting: Scope | null = null;
  let running = false;
  async function run() {
    running = true;
    while (waiting) {
      const scope = waiting;
      waiting = null;
      let outcome: SaveOutcome;
      try {
        await save(scope);
        outcome = { scope, ok: true };
      } catch (e) {
        outcome = { scope, ok: false, error: e instanceof ApiError ? e : ApiError.network(e) };
      }
      if (!waiting) settle(outcome);
    }
    running = false;
  }
  return {
    choose(scope: Scope) {
      waiting = scope;
      if (!running) void run();
    },
    /** Whether a choice is still being saved or waiting to be. */
    get busy() {
      return running;
    },
  };
}

/** POST /api/prefs with a scope; a refusal throws the route's answer as an ApiError. keepalive: it still lands when the next click leaves the page. */
export async function postScope(scope: Scope): Promise<void> {
  let res: Response;
  try {
    res = await fetch("/api/prefs", { method: "POST", keepalive: true, headers: { "content-type": "application/json" }, body: JSON.stringify({ scope }) });
  } catch (e) {
    throw ApiError.network(e);
  }
  if (!res.ok) throw ApiError.from(res.status, await res.json().catch(() => null));
}
