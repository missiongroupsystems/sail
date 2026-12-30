import { withOwnTransaction } from "../db/client.js";
import { AppError } from "../lib/errors.js";
import { plural } from "@sail/shared";

/**
 * Wrong-PIN lockout: 5 wrong PINs lock the scope for 30
 * seconds. The scope is the station, so wrong sign-in PINs and wrong manager
 * approval PINs on one iPad add up on one counter; off a station (a back-office
 * approval request) it is the requesting staff member. The counter is in Postgres and every write commits on its own, so it holds
 * across API machines and survives the refused request's rollback.
 */
export const PIN_MAX_FAILURES = 5;
export const PIN_LOCK_SECONDS = 30;

/**
 * How many attempts lock a scope, for how long, and what the locked message names. Back-office passwords use the same
 * counter. With `delay`, each attempt after the first `after` also holds the scope for a doubling pause (2, 4, 8 ...
 * seconds, at most `maxSeconds`), so the rate of guesses stays bounded without a long lock anyone could trigger.
 */
export type AttemptLimits = { maxFailures: number; lockSeconds: number; what: string; delay?: { after: number; maxSeconds: number }; forgetAfterSeconds?: number };
const PIN_LIMITS: AttemptLimits = { maxFailures: PIN_MAX_FAILURES, lockSeconds: PIN_LOCK_SECONDS, what: "wrong PINs" };

/**
 * Setting a PIN someone already has is refused, and that answer says someone has it. Each person may run into a taken
 * PIN a few times; then setting any PIN waits, so the staff form or an import cannot be used to find colleagues' PINs.
 * The scope is `pin_taken:` and the person's pinScope.
 */
export const PIN_TAKEN_LIMITS: AttemptLimits = { maxFailures: 5, lockSeconds: 900, what: "PINs that someone already uses", forgetAfterSeconds: 3600 };

export function pinScope(p: { stationId?: string; id: string }): string {
  return p.stationId ? `station:${p.stationId}` : `staff:${p.id}`;
}

function locked(retry: number, what: string): AppError {
  return new AppError("rate_limited", `Too many ${what}`, { remedy: `Try again in ${plural(retry, "second")}.`, details: { retry_after_seconds: retry } });
}

/**
 * Count this PIN attempt before the PIN is checked, and throw `rate_limited` while the scope is locked. The fifth
 * attempt locks the scope and starts a fresh count, so a burst of concurrent guesses gets five tries, not one each.
 */
export async function takePinAttempt(merchantId: string, scope: string, limits: AttemptLimits = PIN_LIMITS): Promise<{ lockedNow: boolean }> {
  const r = await withOwnTransaction(async (sql) => {
    // Create the row or lock the one there, in one statement: concurrent attempts are counted one after another, and a
    // sign-in that clears the count at this moment cannot take the row away before it is read.
    const [row] = await sql<{ failures: number; retry: number | null; idle: number }[]>`insert into pin_attempts as a (merchant_id, scope) values (${merchantId}, ${scope}) on conflict (merchant_id, scope) do update set failures = a.failures returning failures, case when locked_until > now() then ceil(extract(epoch from locked_until - now()))::int end as retry, extract(epoch from now() - updated_at)::int as idle`;
    if (row!.retry != null) return { retry: row!.retry, lockedNow: false };
    // With `forgetAfterSeconds`, a quiet spell clears the count, so old failures never add up to a lock.
    const n = (limits.forgetAfterSeconds && row!.idle > limits.forgetAfterSeconds ? 0 : row!.failures) + 1;
    const lock = n >= limits.maxFailures;
    const pause = !lock && limits.delay && n > limits.delay.after ? Math.min(2 ** (n - limits.delay.after), limits.delay.maxSeconds) : 0;
    const until = lock ? sql`now() + make_interval(secs => ${limits.lockSeconds})` : pause ? sql`now() + make_interval(secs => ${pause})` : sql`locked_until`;
    await sql`update pin_attempts set failures = ${lock ? 0 : n}, locked_until = ${until}, updated_at = now() where merchant_id = ${merchantId} and scope = ${scope}`;
    return { retry: null, lockedNow: lock };
  });
  if (r.retry != null) throw locked(Math.max(1, r.retry), limits.what);
  return { lockedNow: r.lockedNow };
}

/** Take back one counted attempt that turned out right, keeping the scope's failures and any lock. */
export async function returnPinAttempt(merchantId: string, scope: string): Promise<void> {
  await withOwnTransaction((sql) => sql`update pin_attempts set failures = greatest(failures - 1, 0) where merchant_id = ${merchantId} and scope = ${scope}`);
}

/**
 * A right PIN clears the count but never a lock: otherwise anyone who knows one PIN could sign in between guesses and
 * keep guessing manager PINs for ever.
 */
export async function clearPinFailures(merchantId: string, scope: string): Promise<void> {
  await withOwnTransaction(
    (sql) => sql`delete from pin_attempts where merchant_id = ${merchantId} and scope = ${scope} and (locked_until is null or locked_until <= now())`,
  );
  await withOwnTransaction((sql) => sql`update pin_attempts set failures = 0 where merchant_id = ${merchantId} and scope = ${scope}`);
}
