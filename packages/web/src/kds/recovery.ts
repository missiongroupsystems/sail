import { ApiError } from "@/lib/api";

/**
 * Whether a failed read means the register could not answer for now: no reply at all (offline, a timeout), a 408 or a
 * 429, or a 5xx while it restarts or is overloaded. The screen then keeps its pairing and tries again by itself. Any
 * other answer is the register's own refusal; a 401 among them (the pairing is gone) un-pairs the screen in the client.
 */
export function registerUnreachable(e: unknown): boolean {
  if (!(e instanceof ApiError)) return true;
  return e.status === 0 || e.status === 408 || e.status === 429 || e.status >= 500;
}

/** How long the screen waits before its next try, after `failures` failed reads in a row: 1 s, doubling, at most 30 s. */
export function retryDelay(failures: number): number {
  return Math.min(30_000, 1000 * 2 ** Math.max(0, failures - 1));
}
