import { ApiError } from "./api";
import type { Scope } from "./cookies";

/** How the newest choice ended: saved, or refused with the answer of POST /api/prefs (`prefsErrorResponse`). */
export type SaveOutcome<T extends Scope = Scope> = { scope: T; ok: true } | { scope: T; ok: false; error: ApiError };

/** A scope as chosen, with when (`choiceStamp`): the cookie keeps the time, so a server render says how old its scope is. */
export type StampedScope = Scope & { at: number };

let lastStamp = 0;
/**
 * When a scope is chosen, in milliseconds: the clock, but always later than the one before in this tab, so two choices
 * in one millisecond still come in order. The server render of a page carries the remembered choice's time
 * (`linkedScope`), and a scope rendered from an older choice than the tab's newest does not replace it.
 */
export function choiceStamp(): number {
  lastStamp = Math.max(Date.now(), lastStamp + 1);
  return lastStamp;
}

/**
 * Whether a server render's scope replaces the one this tab shows. Not while a choice is still being saved (the render
 * read the cookie before it landed), nor when it was resolved from a choice older than the tab's newest (a render asked
 * for before that choice was saved, landing after it): the last choice wins, on screen as in the cookie. A link's scope
 * (`followed`) is newer than any choice.
 */
export function renderStands(render: { chosenAt: number; followed: boolean }, tab: { busy: boolean; chosenAt: number }): boolean {
  if (tab.busy) return false;
  return render.followed || render.chosenAt >= tab.chosenAt;
}

/**
 * Saves scope choices one at a time, the newest winning. A choice made while another is being saved waits for it, and
 * only the newest of those waiting is sent, so quick choices (A, then B, then C) end saved as C, never as a slower
 * answer for B. `settle` hears only how the newest choice ended: an earlier one's answer is out of date by then.
 */
export function scopeSaver<T extends Scope>(save: (scope: T) => Promise<void>, settle: (outcome: SaveOutcome<T>) => void) {
  let waiting: T | null = null;
  let running = false;
  async function run() {
    running = true;
    while (waiting) {
      const scope = waiting;
      waiting = null;
      let outcome: SaveOutcome<T>;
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
    choose(scope: T) {
      waiting = scope;
      if (!running) void run();
    },
    /** Whether a choice is still being saved or waiting to be. */
    get busy() {
      return running;
    },
  };
}

/**
 * POST /api/prefs with a scope and when it was chosen (now, unless given); a refusal throws the route's answer as an
 * ApiError. keepalive: it still lands when the next click leaves the page.
 */
export async function postScope(scope: Scope & { at?: number }): Promise<void> {
  let res: Response;
  try {
    const body = { scope: { brandId: scope.brandId, outletId: scope.outletId, at: scope.at ?? choiceStamp() } };
    res = await fetch("/api/prefs", { method: "POST", keepalive: true, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  } catch (e) {
    throw ApiError.network(e);
  }
  if (!res.ok) throw ApiError.from(res.status, await res.json().catch(() => null));
}
