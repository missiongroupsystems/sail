import { ApiError } from "@/lib/api";

/**
 * Whether a failed read means the register could not answer for now: no reply at all (offline, a timeout, no answer),
 * a 408 or a 429, or a 5xx while it restarts or is overloaded. The screen then keeps its pairing and tries again by
 * itself. Anything else is shown as it is: the register's own refusal (a 401 among them un-pairs the screen in the
 * client), a session that has ended, or an error on this screen while it read the answer.
 */
export function registerUnreachable(e: unknown): boolean {
  if (!(e instanceof ApiError)) return false;
  // The client gives every "no reply" (network, timeout, no answer) the code `unavailable` and status 0.
  if (e.status === 0) return e.code === "unavailable";
  return e.status === 408 || e.status === 429 || e.status >= 500;
}

/**
 * Whether the register's answer means this screen's pairing is gone: a 401 (the station was unpaired or archived, or
 * paired again on another device). Every other refusal (a 400, 403, 404 or 409) or an error on this screen says
 * nothing about the pairing, so the screen does not ask for it.
 */
export function unpairedBy(e: unknown): boolean {
  return e instanceof ApiError && e.status === 401;
}

/** How long the screen waits before its next try, after `failures` failed reads in a row: 1 s, doubling, at most 30 s. */
export function retryDelay(failures: number): number {
  return Math.min(30_000, 1000 * 2 ** Math.max(0, failures - 1));
}
