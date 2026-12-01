import { randomUUID } from "node:crypto";
import { plural } from "@sail/shared";
import type { TransactionSql } from "postgres";
import { withDeliveryTransaction } from "../db/client.js";
import type { events } from "../db/schema/index.js";
import { logger } from "../logger.js";
import { consumerErrorText, ERROR_TEXT_MAX } from "./error-text.js";
import { toConsumerEvent } from "./event.js";
import { consumerRecords } from "./records.js";
import { eventConsumer, eventConsumers, type RegisteredConsumer } from "./registry.js";

/**
 * Delivery of events to consumers, in the `consumers` process role (docs/extensions.md, "Event consumers").
 *
 * A stream is one outlet's events, or one merchant's merchant-level events. Each (consumer, stream) has a cursor: the
 * last seq done. A seq is assigned under the stream's counter row lock, held until commit, so a stream has no gaps
 * and seq n+1 is never visible before n: the committed counter is the stream's high-water mark, and everything up to it
 * is committed. Delivery takes one event at a time per stream, under a lease with a random token, and calls the handler
 * with no lock or transaction held. Only an update naming both the seq it expects and its own token moves the cursor,
 * so a second process, or a late call from this one, can never move it twice or backwards.
 */

/** Fixed limits (not settings). Tests shorten them with `setConsumerLimitsForTests`. */
export const CONSUMER_LIMITS = Object.freeze({
  /** A handler call past this is aborted (its signal), and is not retried while it has not settled. */
  handlerMs: 30_000,
  /** A lease is renewed while its call has not settled; if the process dies, it runs out and the event is delivered again. */
  leaseMs: 120_000,
  renewMs: 20_000,
  /** Failed attempts before an event is parked, and the waits between them: 2, 4, 8, 16 s (at most 60 s). */
  maxAttempts: 5,
  backoffBaseMs: 2_000,
  backoffMaxMs: 60_000,
  /** Handler calls running at once in one process (a call past its time limit no longer counts). */
  inFlight: 4,
  pollMs: 1_000,
  /** A claim crosses at most this many events the consumer did not ask for; the next claim carries on from there. */
  scanStep: 10_000,
  /** How long a stop waits for calls already running (then up to 5 s to close the connections: docs/self-hosting.md). */
  stopWaitMs: 8_000,
  /** How often a process says it is alive: `last_tick_at` on each enabled consumer, and a log line with counts. */
  heartbeatMs: 60_000,
  /**
   * While an Admin pause, resume or disable of the consumer at the merchant waits or runs (`tryAdminLock`), a call's
   * outcome waits this long before it is recorded again; the stream's lease still holds.
   */
  adminWaitMs: 50,
  /** A replay's failed claims are counted again from 1 once this long has passed since the last one. */
  replayFailureQuietMs: 15 * 60_000,
});
type Limits = { -readonly [K in keyof typeof CONSUMER_LIMITS]: number };
let limits: Limits = { ...CONSUMER_LIMITS };
export function setConsumerLimitsForTests(over: Partial<Limits> | null) {
  limits = { ...CONSUMER_LIMITS, ...over };
}
/**
 * For tests. `betweenReads` runs between reading a stream's high-water mark and reading its events (the lost-event
 * case); `renew` runs before a lease is renewed (a throw stands for a failed renewal).
 */
export const consumerTestHooks: {
  betweenReads?: (cursor: { outlet_id: string | null; last_seq: number }) => Promise<void>;
  renew?: () => Promise<void>;
  /** Runs just before an event is parked, under the replay lock: at a claim (behind its aggregate, or out of attempts) or a finish. */
  beforePark?: (seq: number) => Promise<void>;
} = {};

export function consumerBackoffMs(attempt: number): number {
  return Math.min(limits.backoffBaseMs * 2 ** (attempt - 1), limits.backoffMaxMs);
}

type EventRow = typeof events.$inferSelect;
type CursorRow = { id: string; consumer: string; merchant_id: string; outlet_id: string | null; last_seq: number; attempts: number; high: number };
type Claim = {
  kind: "stream" | "replay";
  consumer: RegisteredConsumer;
  /** The cursor (stream) or the parked row (replay) whose lease this is. */
  leaseId: string;
  token: string;
  /** Stream: the cursor's last_seq while leased; the cursor moves only from this value. */
  expect: number;
  row: EventRow;
  attempt: number;
  /** When (performance.now()) the transaction that took the lease started: the lease runs out no sooner than leaseMs later. */
  leaseFrom: number;
};

const eventColumns = (t: TransactionSql) =>
  t`id, merchant_id as "merchantId", outlet_id as "outletId", seq, business_date::text as "businessDate", occurred_at as "occurredAt", type,
    aggregate_kind as "aggregateKind", aggregate_id as "aggregateId", aggregate_version as "aggregateVersion", operation_id as "operationId",
    idempotency_key as "idempotencyKey", actor, approval, reason, causation_id as "causationId", correlation_id as "correlationId", payload`;

const leaseFor = () => limits.leaseMs / 1000;
export { consumerErrorText };

/** The key of a consumer's replay lock at one merchant (`lockReplays`, and the replay operation). */
export const replayLockKey = (consumer: string, merchantId: string) => `event-consumer-replay:${consumer}:${merchantId}`;
/** The key of a consumer's Admin lock at one merchant (`tryAdminLock`, and pause, resume and disable). */
export const adminLockKey = (consumer: string, merchantId: string) => `event-consumer-admin:${consumer}:${merchantId}`;
/** A (consumer, merchant) pair, as the pump's lists of pairs to pass over hold it. */
const pairKey = (consumer: string, merchantId: string) => `${consumer} ${merchantId}`;

/**
 * The Admin lock (lock order: `claimStreamOnce`). Pause, resume and disable take it exclusively, waiting, before they
 * lock the enable row FOR UPDATE; delivery only tries it in shared mode, never waits for it, and backs off when it
 * cannot have it. A try fails while an Admin request holds it or waits for it, so delivery never queues ahead of an
 * Admin request: once one asks, it waits only for the delivery transactions already holding it, which are short, and
 * new KEY SHARE lockers of the enable row cannot keep its FOR UPDATE waiting (they no longer come).
 */
async function tryAdminLock(t: TransactionSql, consumer: string, merchantId: string): Promise<boolean> {
  const [r] = await t<{ ok: boolean }[]>`select pg_try_advisory_xact_lock_shared(hashtextextended(${adminLockKey(consumer, merchantId)}, 0)) as ok`;
  return !!r?.ok;
}
/** A claim that passed over a (consumer, merchant) pair this time: its locks are held elsewhere. */
type Busy = { busy: string; admin: boolean };
const isBusy = (x: unknown): x is Busy => typeof x === "object" && x !== null && "busy" in x;

/**
 * One advisory lock per (consumer, merchant), held until commit. Parking an event (which reads the aggregate's parked
 * head and its replay request), recording a replay's outcome (which marks rows replayed or clears the request) and
 * a replay request (which marks every open parked row) take it, so none misses a row another has just written. One
 * lock, not one per aggregate: a request to replay thousands of parked aggregates takes a constant number of locks.
 * A transaction takes it at most once, after any cursor row it holds and before it writes a parked row.
 */
async function lockReplays(t: TransactionSql, consumer: string, merchantId: string) {
  await t`select pg_advisory_xact_lock(hashtextextended(${replayLockKey(consumer, merchantId)}, 0))`;
}

/** The aggregate's first parked event not yet replayed, if any, and whether a replay of the aggregate is under way. */
async function parkedHead(t: TransactionSql, consumer: string, row: EventRow): Promise<{ id: string; requested: Date | null } | null> {
  const [h] = await t<{ id: string | null; requested: Date | null }[]>`select min(id)::text as id, max(replay_requested_at) as requested from event_consumer_parked
    where consumer = ${consumer} and merchant_id = ${row.merchantId} and aggregate_kind = ${row.aggregateKind} and aggregate_id = ${row.aggregateId} and replayed_at is null`;
  return h?.id ? { id: h.id, requested: h.requested } : null;
}

async function park(t: TransactionSql, consumer: string, row: EventRow, p: { behind: { id: string; requested: Date | null } | null; attempts: number; error: string }) {
  await consumerTestHooks.beforePark?.(row.seq);
  await t`insert into event_consumer_parked (consumer, merchant_id, outlet_id, seq, event_id, event_type, aggregate_kind, aggregate_id, behind_id, attempts, error, replay_requested_at)
    values (${consumer}, ${row.merchantId}, ${row.outletId}, ${row.seq}, ${row.id}, ${row.type}, ${row.aggregateKind}, ${row.aggregateId}, ${p.behind?.id ?? null}, ${p.attempts}, ${p.error}, ${p.behind?.requested ?? null})
    on conflict (consumer, event_id) do nothing`;
}

/**
 * Cursors for streams that appeared after the consumer was enabled (enabling wrote the others): they start at 0. Only
 * the enable rows that lack a cursor are locked (KEY SHARE, so that every tick does not lock every enable row and hold
 * up a pause), and one another session holds (pause, resume, disable) is skipped until the next tick, so this never
 * waits for an Admin request (lock order: `claimStreamOnce`).
 */
async function discoverStreams(names: string[]) {
  await withDeliveryTransaction(
    (t) => t`with e as (select consumer, merchant_id from event_consumer_merchants em where consumer = any(${names}::text[])
        and (exists (select 1 from outlet_sequences s where s.merchant_id = em.merchant_id
              and not exists (select 1 from event_consumer_cursors c where c.consumer = em.consumer and c.merchant_id = em.merchant_id and c.outlet_id = s.outlet_id))
          or exists (select 1 from merchant_sequences s where s.merchant_id = em.merchant_id
              and not exists (select 1 from event_consumer_cursors c where c.consumer = em.consumer and c.merchant_id = em.merchant_id and c.outlet_id is null)))
        for key share skip locked)
      insert into event_consumer_cursors (consumer, merchant_id, outlet_id, last_seq)
      select e.consumer, s.merchant_id, s.outlet_id, 0 from e join outlet_sequences s on s.merchant_id = e.merchant_id
      where not exists (select 1 from event_consumer_cursors c where c.consumer = e.consumer and c.merchant_id = e.merchant_id and c.outlet_id = s.outlet_id)
      union all
      select e.consumer, s.merchant_id, null, 0 from e join merchant_sequences s on s.merchant_id = e.merchant_id
      where not exists (select 1 from event_consumer_cursors c where c.consumer = e.consumer and c.merchant_id = e.merchant_id and c.outlet_id is null)
      on conflict do nothing`,
  );
}

/**
 * Claims the next event of one stream that has work, passing over the (consumer, merchant) pairs in `skip`. "moved"
 * when the cursor moved without a handler call (only types the consumer did not ask for, or an event parked behind its
 * aggregate) or the claim failed and its stream was put back; "parked" when its event was parked out of attempts; busy
 * when its pair's Admin lock or enable row is held elsewhere (the pump passes over that pair for the rest of its pass);
 * null when no stream has work.
 *
 * Lock order, the same in every transaction that delivers, parks, replays or disables, so none can deadlock another:
 * A -> E -> C -> R -> P. A is the Admin lock (`tryAdminLock`): pause, resume and disable take it exclusively and wait;
 * delivery only tries it, shared, and never waits. E is the enable row: delivery takes it KEY SHARE, only while it
 * holds A; pause, resume and disable take it FOR UPDATE, only while they hold A. C is cursor rows, R the replay lock
 * (`lockReplays`), P parked rows. A claim takes its cursor row first, skipping one another session holds, then tries A
 * and E, skipping both: it waits for none of the three, so taking C before them cannot deadlock. Inserting a parked row
 * then needs no further lock on the enable row (its foreign key check takes the KEY SHARE the claim already holds).
 *
 * So no claim or finish waits for anything an Admin pause, resume or disable holds (while delivery holds A in shared
 * mode no Admin request can hold A, E FOR UPDATE, or the cursor and parked rows its cascade deletes), and an Admin
 * request waits only for the delivery transactions that held A when it asked, never for new ones: the KEY SHARE
 * lockers of a busy enable row (claims and finishes, one after another, while parking keeps the replay lock busy)
 * could otherwise keep its FOR UPDATE waiting without end. Disable, which then deletes cursors and parked rows by the
 * cascade, never holds what a delivery transaction waits for.
 *
 * A claim that fails (a statement timeout, say) changes nothing in its transaction, so the same stream, waiting longest,
 * would be picked first again on every tick and hold up every other. So its stream waits before it is tried again
 * (2, 4, 8 s and on, at most 60 s, counted in `failures`), with the error as its last error.
 */
async function claimStream(names: string[], skip: Set<string>, failures: Map<string, number>): Promise<Claim | Busy | "moved" | "parked" | null> {
  let picked: string | null = null;
  try {
    const claim = await claimStreamOnce(names, skip, (id) => (picked = id));
    if (picked) failures.delete(picked);
    return claim;
  } catch (err) {
    if (!picked) throw err;
    const id: string = picked;
    const n = (failures.get(id) ?? 0) + 1;
    failures.set(id, n);
    const wait = consumerBackoffMs(n);
    const error = `claiming the next event failed: ${consumerErrorText(err)}`.slice(0, ERROR_TEXT_MAX);
    logger.warn({ err, cursor_id: id, retry_in_ms: wait }, "claiming an event consumer's next event failed; its stream waits and the others go on");
    await withDeliveryTransaction(
      (t) => t`update event_consumer_cursors set next_attempt_at = now() + make_interval(secs => ${wait / 1000}), last_error = ${error}, updated_at = now()
        where id = ${id} and (leased_until is null or leased_until < now())`,
    );
    return "moved";
  }
}

async function claimStreamOnce(names: string[], skip: Set<string>, pick: (cursorId: string) => void): Promise<Claim | Busy | "moved" | "parked" | null> {
  const leaseFrom = performance.now();
  return withDeliveryTransaction(async (t) => {
    // 1. A stream with work and its high-water mark, in one statement: the committed counter, so every event up to it
    // is committed and visible to the next statement.
    const [c] = await t<CursorRow[]>`
      select c.id, c.consumer, c.merchant_id, c.outlet_id, c.last_seq, c.attempts, coalesce(os.next_seq, ms.next_seq) - 1 as high
      from event_consumer_cursors c
      join event_consumer_merchants e on e.consumer = c.consumer and e.merchant_id = c.merchant_id and not e.paused
      left join outlet_sequences os on c.outlet_id is not null and os.outlet_id = c.outlet_id
      left join merchant_sequences ms on c.outlet_id is null and ms.merchant_id = c.merchant_id
      where c.consumer = any(${names}::text[]) and c.next_attempt_at <= now() and (c.leased_until is null or c.leased_until < now())
        and coalesce(os.next_seq, ms.next_seq) - 1 > c.last_seq
        and not (c.consumer || ' ' || c.merchant_id::text = any(${[...skip]}::text[]))
      order by c.next_attempt_at
      limit 1
      for update of c skip locked`;
    if (!c) return null;
    pick(c.id);
    // The Admin lock, then the enable row, neither waited for (lock order above). Paused meanwhile: passed over too.
    const busy = { busy: pairKey(c.consumer, c.merchant_id), admin: true };
    if (!(await tryAdminLock(t, c.consumer, c.merchant_id))) return busy;
    const [e] = await t`select 1 from event_consumer_merchants where consumer = ${c.consumer} and merchant_id = ${c.merchant_id} and not paused for key share skip locked`;
    if (!e) return busy;
    const consumer = eventConsumer(c.consumer);
    if (!consumer) throw new Error(`event consumer ${c.consumer} is not registered in this process`);
    await consumerTestHooks.betweenReads?.({ outlet_id: c.outlet_id, last_seq: Number(c.last_seq) });
    // 2. Its first event of a wanted type up to that mark, never past it: under READ COMMITTED this statement sees
    // later commits too, and an event committed after step 1 is past the mark, so it waits for the next claim instead
    // of being skipped when the cursor moves to the mark. At most `scanStep` events at a time, so one claim never
    // reads a long backlog of events the consumer does not want (after a long pause, say): the next claim goes on.
    const upto = Math.min(Number(c.high), Number(c.last_seq) + limits.scanStep);
    const stream = c.outlet_id ? t`outlet_id = ${c.outlet_id}` : t`merchant_id = ${c.merchant_id} and outlet_id is null`;
    const [row] = await t<EventRow[]>`select ${eventColumns(t)} from events
      where ${stream} and seq > ${c.last_seq} and seq <= ${upto} and type = any(${consumer.storedTypes}::text[])
      order by seq limit 1`;
    if (!row) {
      await t`update event_consumer_cursors set last_seq = ${upto}, attempts = 0, last_error = null, next_attempt_at = now(), updated_at = now() where id = ${c.id}`;
      return "moved";
    }
    // 3. An earlier event of its aggregate is parked: park this one behind it, without calling the handler.
    let head = await parkedHead(t, consumer.name, row);
    if (head) {
      await lockReplays(t, consumer.name, row.merchantId);
      head = await parkedHead(t, consumer.name, row);
    }
    if (head) {
      await park(t, consumer.name, row, { behind: head, attempts: 0, error: `parked behind parked event ${head.id} of the same ${row.aggregateKind}` });
      await t`update event_consumer_cursors set last_seq = ${row.seq}, attempts = 0, last_error = null, next_attempt_at = now(), updated_at = now() where id = ${c.id}`;
      return "moved";
    }
    // 4. Lease it. Attempts count the event after last_seq, so a skip to a new event starts again at 1.
    const same = Number(c.last_seq) === row.seq - 1;
    const attempt = (same ? c.attempts : 0) + 1;
    // Past the last attempt here means the earlier ones never reported an outcome: the handler ended its process, never
    // returned, or its outcome could not be recorded. Park it without calling the handler, so it cannot take the
    // process (and every other stream) down again.
    if (attempt > limits.maxAttempts) {
      const error = `parked after ${plural(c.attempts, "attempt")} that never reported an outcome (the process ended or stopped during the call, or the outcome could not be recorded)`;
      await lockReplays(t, consumer.name, row.merchantId);
      await park(t, consumer.name, row, { behind: await parkedHead(t, consumer.name, row), attempts: c.attempts, error });
      await t`update event_consumer_cursors set last_seq = ${row.seq}, attempts = 0, last_error = ${error}, lease_token = null, leased_until = null, next_attempt_at = now(), updated_at = now() where id = ${c.id}`;
      return "parked";
    }
    const token = randomUUID();
    await t`update event_consumer_cursors set last_seq = ${row.seq - 1}, attempts = ${attempt}, lease_token = ${token},
      leased_until = now() + make_interval(secs => ${leaseFor()}), last_error = ${same ? t`last_error` : null}, updated_at = now() where id = ${c.id}`;
    return { kind: "stream", consumer, leaseId: c.id, token, expect: row.seq - 1, row, attempt, leaseFrom };
  });
}

type ReplayRow = { id: string; consumer: string; merchant_id: string; aggregate_kind: string; aggregate_id: string };

/** Ends an aggregate's replay with `error` on its first parked event: the events stay parked until a person replays them again. */
async function stopReplay(t: TransactionSql, p: ReplayRow, error: string) {
  await t`update event_consumer_parked set error = ${error}, lease_token = null, leased_until = null where id = ${p.id}`;
  await t`update event_consumer_parked set replay_requested_at = null where consumer = ${p.consumer} and merchant_id = ${p.merchant_id}
    and aggregate_kind = ${p.aggregate_kind} and aggregate_id = ${p.aggregate_id} and replayed_at is null`;
}

const REPLAY_NEVER_REPORTED =
  "replay stopped: its attempt never reported an outcome (the process ended or stopped during the call, or the outcome could not be recorded). A replay is one attempt, so the handler was not called again; replay it again to retry";

/**
 * Claims the first parked event of an aggregate a person asked to replay, passing over the (consumer, merchant) pairs
 * in `skip`. "moved" when it stopped a replay instead of claiming it; busy when the pair's locks are held elsewhere (the
 * pump then passes over that pair, and the next candidate, of another merchant say, can go in the same pass); null
 * when there is none to claim.
 *
 * A replay is one attempt. A parked event still holding a lease token, past its lease, was claimed by an earlier
 * replay attempt that never reported an outcome: the handler ended its process, the process died or stopped during the
 * call, or the outcome could not be recorded. That attempt is the replay's one: the replay is stopped, with the reason
 * as the event's error, without calling the handler again, so an event that kills the process cannot do it again and
 * again (and take every other stream's calls down with it).
 *
 * Lock order as in `claimStreamOnce`: the Admin lock (tried, shared), the enable row's KEY SHARE, the replay lock, then
 * the parked row. None of them is waited for: if another session holds one, this is busy for that pair.
 */
async function claimReplay(names: string[], skip: Set<string>, pick: (p: ReplayRow) => void = () => {}): Promise<Claim | Busy | "moved" | null> {
  const leaseFrom = performance.now();
  return withDeliveryTransaction(async (t) => {
    const [c] = await t<ReplayRow[]>`
      select p.id::text, p.consumer, p.merchant_id, p.aggregate_kind, p.aggregate_id::text from event_consumer_parked p
      join event_consumer_merchants e on e.consumer = p.consumer and e.merchant_id = p.merchant_id and not e.paused
      where p.consumer = any(${names}::text[]) and p.replayed_at is null and p.replay_requested_at is not null
        and (p.leased_until is null or p.leased_until < now())
        and p.id = (select min(q.id) from event_consumer_parked q where q.consumer = p.consumer and q.merchant_id = p.merchant_id
          and q.aggregate_kind = p.aggregate_kind and q.aggregate_id = p.aggregate_id and q.replayed_at is null)
        and not (p.consumer || ' ' || p.merchant_id::text = any(${[...skip]}::text[]))
      order by p.id
      limit 1`;
    if (!c) return null;
    pick(c);
    if (!(await tryAdminLock(t, c.consumer, c.merchant_id))) return { busy: pairKey(c.consumer, c.merchant_id), admin: true };
    const busy = { busy: pairKey(c.consumer, c.merchant_id), admin: false };
    const [e] = await t`select 1 from event_consumer_merchants where consumer = ${c.consumer} and merchant_id = ${c.merchant_id} and not paused for key share skip locked`;
    if (!e) return busy;
    const [l] = await t<{ ok: boolean }[]>`select pg_try_advisory_xact_lock(hashtextextended(${replayLockKey(c.consumer, c.merchant_id)}, 0)) as ok`;
    if (!l?.ok) return busy;
    const [p] = await t<{ event_id: string; attempts: number; lease_token: string | null }[]>`
      select event_id, attempts, lease_token from event_consumer_parked p
      where id = ${c.id} and replayed_at is null and replay_requested_at is not null and (leased_until is null or leased_until < now())
        and id = (select min(q.id) from event_consumer_parked q where q.consumer = p.consumer and q.merchant_id = p.merchant_id
          and q.aggregate_kind = p.aggregate_kind and q.aggregate_id = p.aggregate_id and q.replayed_at is null)
      for update skip locked`;
    if (!p) return busy;
    if (p.lease_token) {
      logger.warn({ consumer: c.consumer, merchant_id: c.merchant_id, parked_id: c.id }, "an event consumer's replay attempt never reported an outcome; the replay is stopped and the handler is not called again");
      await stopReplay(t, c, REPLAY_NEVER_REPORTED);
      return "moved";
    }
    const consumer = eventConsumer(c.consumer);
    if (!consumer) throw new Error(`event consumer ${c.consumer} is not registered in this process`);
    const [row] = await t<EventRow[]>`select ${eventColumns(t)} from events where id = ${p.event_id}`;
    if (!row) throw new Error(`parked event ${p.event_id} is not in the event log`);
    const token = randomUUID();
    await t`update event_consumer_parked set attempts = attempts + 1, lease_token = ${token}, leased_until = now() + make_interval(secs => ${leaseFor()}) where id = ${c.id}`;
    return { kind: "replay", consumer, leaseId: c.id, token, expect: -1, row, attempt: p.attempts + 1, leaseFrom };
  });
}

/**
 * `claimReplay`, never throwing. A replay claim that fails (a statement timeout, a parked event whose event row cannot
 * be read) would fail the same way on every tick, before any stream is claimed. So a failure is recorded as the parked
 * event's error, replays are not tried again in this pump (it goes on to streams), and after `maxAttempts` failures in
 * this process the replay is stopped, with the error, until a person replays it again. "failed": no replay this pump.
 * The count starts again after a claim of that parked event goes through, or once `replayFailureQuietMs` has passed
 * since its last failure, so failures scattered over hours do not add up to a stopped replay.
 */
async function claimReplayOrRecord(names: string[], skip: Set<string>, failures: Map<string, { n: number; at: number }>): Promise<Claim | Busy | "moved" | "failed" | null> {
  let picked: ReplayRow | null = null;
  try {
    const claim = await claimReplay(names, skip, (p) => (picked = p));
    if (picked && claim && !isBusy(claim)) failures.delete((picked as ReplayRow).id);
    return claim;
  } catch (err) {
    const p = picked as ReplayRow | null;
    logger.warn({ err, parked_id: p?.id }, "claiming an event consumer's replay failed; replays wait for the next tick and the streams go on");
    if (!p) return "failed";
    const now = performance.now();
    const last = failures.get(p.id);
    const n = last && now - last.at < limits.replayFailureQuietMs ? last.n + 1 : 1;
    failures.set(p.id, { n, at: now });
    const text = consumerErrorText(err);
    try {
      await withDeliveryTransaction(async (t) => {
        // Lock order as in claimReplay; waiting is safe here, as nothing else is held, but an Admin request is not
        // waited for: the failure is then recorded at the next one.
        if (!(await tryAdminLock(t, p.consumer, p.merchant_id))) return;
        await t`select 1 from event_consumer_merchants where consumer = ${p.consumer} and merchant_id = ${p.merchant_id} for key share`;
        await lockReplays(t, p.consumer, p.merchant_id);
        const [open] = await t`select 1 from event_consumer_parked where id = ${p.id} and replayed_at is null and replay_requested_at is not null and (leased_until is null or leased_until < now()) for update`;
        if (!open) return;
        if (n >= limits.maxAttempts) await stopReplay(t, p, `replay stopped after ${plural(n, "failed claim")}: ${text}`.slice(0, ERROR_TEXT_MAX));
        else await t`update event_consumer_parked set error = ${`claiming the replay failed: ${text}`.slice(0, ERROR_TEXT_MAX)} where id = ${p.id}`;
      });
      if (n >= limits.maxAttempts) failures.delete(p.id);
    } catch (e) {
      logger.warn({ err: e, parked_id: p.id }, "recording that an event consumer's replay could not be claimed failed");
    }
    return "failed";
  }
}

type Outcome = { ok: true } | { ok: false; error: string };

/**
 * Records the outcome with an update fenced by the lease. False when the lease was no longer this call's, or the
 * consumer was disabled meanwhile; "busy", having changed nothing, while an Admin pause, resume or disable of the
 * consumer at the merchant waits or runs. The Admin lock (tried, shared) and the enable row's KEY SHARE come first
 * (lock order: `claimStreamOnce`).
 */
async function finish(cl: Claim, out: Outcome): Promise<boolean | "busy"> {
  return withDeliveryTransaction(async (t) => {
    const { row } = cl;
    if (!(await tryAdminLock(t, cl.consumer.name, row.merchantId))) return "busy";
    const [enabled] = await t`select 1 from event_consumer_merchants where consumer = ${cl.consumer.name} and merchant_id = ${row.merchantId} for key share`;
    if (!enabled) return false;
    if (cl.kind === "replay") {
      await lockReplays(t, cl.consumer.name, row.merchantId);
      if (out.ok) return (await t`update event_consumer_parked set replayed_at = now(), lease_token = null, leased_until = null where id = ${cl.leaseId} and lease_token = ${cl.token} and replayed_at is null`).count === 1;
      // A replay stops at the first failure; the aggregate stays parked until a person replays it again.
      const [held] = await t`select 1 from event_consumer_parked where id = ${cl.leaseId} and lease_token = ${cl.token} and replayed_at is null for update`;
      if (!held) return false;
      await stopReplay(t, { id: cl.leaseId, consumer: cl.consumer.name, merchant_id: row.merchantId, aggregate_kind: row.aggregateKind, aggregate_id: row.aggregateId }, out.error);
      return true;
    }
    const fence = t`id = ${cl.leaseId} and last_seq = ${cl.expect} and lease_token = ${cl.token}`;
    if (out.ok) return (await t`update event_consumer_cursors set last_seq = ${row.seq}, attempts = 0, last_error = null, lease_token = null, leased_until = null, next_attempt_at = now(), updated_at = now() where ${fence}`).count === 1;
    if (cl.attempt < limits.maxAttempts) {
      return (await t`update event_consumer_cursors set lease_token = null, leased_until = null, last_error = ${out.error},
        next_attempt_at = now() + make_interval(secs => ${consumerBackoffMs(cl.attempt) / 1000}), updated_at = now() where ${fence}`).count === 1;
    }
    // Out of attempts: park it and move on. Later events of its aggregate are parked behind it.
    const r = await t`update event_consumer_cursors set last_seq = ${row.seq}, attempts = 0, last_error = ${out.error}, lease_token = null, leased_until = null, next_attempt_at = now(), updated_at = now() where ${fence}`;
    if (r.count !== 1) return false;
    await lockReplays(t, cl.consumer.name, row.merchantId);
    await park(t, cl.consumer.name, row, { behind: await parkedHead(t, cl.consumer.name, row), attempts: cl.attempt, error: out.error });
    return true;
  });
}

/**
 * Renews a lease that is still this call's and has not run out by the database's clock. False when it is another's, or
 * has run out (another process may have taken it since, or may at any moment).
 */
async function renew(cl: Claim): Promise<boolean> {
  await consumerTestHooks.renew?.();
  return withDeliveryTransaction(async (t) => {
    const until = t`now() + make_interval(secs => ${leaseFor()})`;
    const held = t`id = ${cl.leaseId} and lease_token = ${cl.token} and leased_until > now()`;
    const r = cl.kind === "stream" ? await t`update event_consumer_cursors set leased_until = ${until} where ${held}` : await t`update event_consumer_parked set leased_until = ${until} where ${held}`;
    return r.count === 1;
  });
}

async function noteTimeout(cl: Claim) {
  const note = `passed its time limit of ${limits.handlerMs / 1000} s and has not settled; it is not retried until it does`;
  await withDeliveryTransaction((t) => (cl.kind === "stream" ? t`update event_consumer_cursors set last_error = ${note}, updated_at = now() where id = ${cl.leaseId} and lease_token = ${cl.token}` : t`update event_consumer_parked set error = ${note} where id = ${cl.leaseId} and lease_token = ${cl.token}`));
}

export type ConsumerRunner = {
  /** Finds new streams and starts as many calls as `inFlight` allows. Resolves with how many claims it made. */
  tick: () => Promise<number>;
  /** For tests: ticks until nothing is left to claim and every call (but those past their time limit) has settled. */
  drain: () => Promise<void>;
  /** Stops claiming, waits for running calls up to `timeoutMs`, then aborts them and stops renewing their leases. */
  stop: (opts?: { timeoutMs?: number }) => Promise<void>;
};

/** One delivery loop. A process runs one; tests run two to stand for two processes. */
export function createConsumerRunner(names: string[] = eventConsumers().map((c) => c.name)): ConsumerRunner {
  let stopped = false;
  let active = 0;
  let pumping: Promise<number> | null = null;
  const claimFailures = new Map<string, number>();
  const replayFailures = new Map<string, { n: number; at: number }>();
  // Since the last heartbeat (`beat`): what this process did, for the log line that says it is alive.
  let lastBeat = 0;
  let beating: Promise<void> | null = null;
  const counts = { delivered: 0, failed: 0, parked: 0, lost: 0 };
  // The heartbeat runs beside the pump, never before it, and cannot hold it up: an enable row another session holds
  // (pause, resume and disable lock it) is skipped this time, and any other lock gives up after 1 s. A failure is
  // logged and the next heartbeat tries again.
  const beat = () => {
    if (beating || Date.now() - lastBeat < limits.heartbeatMs) return;
    lastBeat = Date.now();
    beating = (async () => {
      try {
        await withDeliveryTransaction(async (t) => {
          await t`select set_config('lock_timeout', '1000ms', true)`;
          await t`update event_consumer_merchants e set last_tick_at = now()
            from (select consumer, merchant_id from event_consumer_merchants where consumer = any(${names}::text[]) for no key update skip locked) l
            where e.consumer = l.consumer and e.merchant_id = l.merchant_id`;
        });
      } catch (err) {
        logger.warn({ err }, "recording that the event consumers are alive failed");
      }
      const running = [...calls.values()];
      logger.info({ consumers: names, running: running.filter((c) => !c.timedOut).length, past_time_limit: running.filter((c) => c.timedOut).length, ...counts }, "event consumers alive");
      counts.delivered = counts.failed = counts.parked = counts.lost = 0;
    })().finally(() => (beating = null));
  };
  type CallState = { timedOut: boolean; lost: boolean; settled: boolean; abort: AbortController; stopRenewing: () => void };
  const calls = new Map<Promise<void>, CallState>();

  const deliver = async (cl: Claim, release: () => void, state: CallState) => {
    const log = logger.child({ consumer: cl.consumer.name, merchant_id: cl.row.merchantId, outlet_id: cl.row.outletId, seq: cl.row.seq, attempt: cl.attempt, replay: cl.kind === "replay" });
    // The lease is renewed every renewMs while the call runs. A renewal that fails (the database cannot be reached, say)
    // is tried again at the next one: the lease still holds until it runs out. The claim is lost, the call aborted and
    // nothing more written for it, whatever it returns, only when the lease is no longer this call's: a renewal finds
    // it another's or run out by the database's clock, or no renewal has gone through by when it runs out. That moment
    // is counted from when the last good renewal (or the claim) was sent, so it comes no later than the database's.
    let expiresAt = cl.leaseFrom + limits.leaseMs;
    let renewing = false;
    let expiry: NodeJS.Timeout | undefined;
    const watchExpiry = () => {
      clearTimeout(expiry);
      expiry = setTimeout(() => lose("it ran out while it could not be renewed"), Math.max(0, expiresAt - performance.now()));
    };
    const lose = (why: string, err?: unknown) => {
      if (state.lost || state.settled) return;
      state.lost = true;
      stopRenewing();
      log.warn({ err }, `event consumer's claim lost (${why}): the call is aborted and its outcome will not be recorded; the event is delivered again once the lease runs out`);
      if (!state.abort.signal.aborted) state.abort.abort(new Error(`the stream's lease was lost (${why})`));
    };
    const renewal = setInterval(() => {
      if (renewing) return;
      renewing = true;
      const sentAt = performance.now();
      renew(cl)
        .then((held) => {
          if (!held) return lose("another process holds the lease now, or it ran out");
          if (state.lost || state.settled) return;
          expiresAt = sentAt + limits.leaseMs;
          watchExpiry();
        })
        .catch((err: unknown) => {
          if (!state.lost && !state.settled) log.warn({ err, lease_left_ms: Math.round(expiresAt - performance.now()) }, "renewing an event consumer's lease failed; it is tried again until the lease runs out");
        })
        .finally(() => (renewing = false));
    }, limits.renewMs);
    const stopRenewing = () => {
      clearInterval(renewal);
      clearTimeout(expiry);
    };
    watchExpiry();
    state.stopRenewing = stopRenewing;
    const limit = setTimeout(() => {
      // Its outcome is unknown: the lease is kept, and the event waits, until the call settles or the process ends.
      state.timedOut = true;
      state.abort.abort(new Error(`time limit of ${limits.handlerMs} ms passed`));
      log.warn({ limit_ms: limits.handlerMs }, "event consumer passed its time limit; waiting for it to settle");
      release();
      if (!state.lost) noteTimeout(cl).catch((err: unknown) => log.warn({ err }, "recording an event consumer's time limit failed"));
    }, limits.handlerMs);
    // Nothing between the call settling and `finish` can throw: the error text is total and the log is guarded, so an
    // outcome is always recorded (or the lease is knowingly left to run out).
    let out: Outcome = { ok: false, error: "failed" };
    try {
      const event = toConsumerEvent(cl.row, cl.attempt);
      // Through a promise, so a handler that throws before it returns one fails this attempt like a rejection.
      await Promise.resolve().then(() => cl.consumer.handle(event, { merchantId: cl.row.merchantId, signal: state.abort.signal, log, records: consumerRecords(cl.row.merchantId, state.abort.signal) }));
      out = { ok: true };
    } catch (e) {
      out = { ok: false, error: consumerErrorText(e) };
      try {
        log.warn({ err: e }, "event consumer failed");
      } catch {
        log.warn({ error: out.error }, "event consumer failed");
      }
    } finally {
      state.settled = true;
      clearTimeout(limit);
      stopRenewing();
    }
    if (state.lost) {
      counts.lost++;
      log.warn({ ok: out.ok }, "event consumer's call settled after its claim was lost; its outcome is not recorded");
      return;
    }
    if (stopped && !out.ok && state.abort.signal.aborted) return; // stopped under it: the lease runs out and it is delivered again
    try {
      let recorded = await finish(cl, out);
      // An Admin pause, resume or disable is under way: it takes a few statements, and the lease holds meanwhile.
      while (recorded === "busy") {
        if (performance.now() + limits.adminWaitMs >= expiresAt) {
          log.warn("event consumer's outcome could not be recorded before its lease ran out, while an Admin request held the consumer; the event is delivered again");
          return;
        }
        await new Promise((ok) => setTimeout(ok, limits.adminWaitMs));
        recorded = await finish(cl, out);
      }
      if (!recorded) log.warn("event consumer's lease was no longer held; its outcome was not recorded");
      else if (out.ok) counts.delivered++;
      else if (cl.kind === "stream" && cl.attempt >= limits.maxAttempts) counts.parked++;
      else counts.failed++;
    } catch (err) {
      log.error({ err }, "recording an event consumer's outcome failed; the lease runs out and the event is delivered again");
    }
  };

  const pump = async (): Promise<number> => {
    let claimed = 0;
    let replays = true;
    // (consumer, merchant) pairs passed over for the rest of this pass: their locks are held elsewhere (an Admin
    // request, or another process's replay), so the next candidate, of another merchant say, goes instead. A replay
    // passed over for its replay lock leaves that merchant's streams to go on.
    const skipReplays = new Set<string>();
    const skipStreams = new Set<string>();
    while (!stopped && active < limits.inFlight) {
      const replay = replays ? await claimReplayOrRecord(names, skipReplays, replayFailures) : null;
      if (replay === "failed") replays = false;
      if (isBusy(replay)) {
        skipReplays.add(replay.busy);
        if (replay.admin) skipStreams.add(replay.busy);
        continue;
      }
      const cl = (replay !== "failed" ? replay : null) ?? (await claimStream(names, skipStreams, claimFailures));
      if (isBusy(cl)) {
        skipStreams.add(cl.busy);
        skipReplays.add(cl.busy);
        continue;
      }
      if (!cl) break;
      claimed++;
      if (cl === "parked") counts.parked++;
      if (cl === "moved" || cl === "parked") continue;
      active++;
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        active--;
        if (!stopped) void tick();
      };
      const state: CallState = { timedOut: false, lost: false, settled: false, abort: new AbortController(), stopRenewing: () => {} };
      const p: Promise<void> = deliver(cl, release, state).finally(() => {
        release();
        calls.delete(p);
      });
      calls.set(p, state);
    }
    return claimed;
  };

  // A tick asked for while a pump runs (a call settled, or the poll) is not dropped: the pump looks once more when it
  // is done, since it may already have passed the work that tick was for.
  let again = false;
  const tick = (): Promise<number> => {
    if (stopped) return Promise.resolve(0);
    if (pumping) {
      again = true;
      return pumping;
    }
    pumping = (async () => {
      try {
        let claimed = 0;
        do {
          again = false;
          await discoverStreams(names);
          beat();
          claimed += await pump();
        } while (again && !stopped);
        return claimed;
      } catch (err) {
        logger.error({ err }, "event consumer delivery failed");
        return 0;
      } finally {
        pumping = null;
      }
    })();
    return pumping;
  };

  return {
    tick,
    drain: async () => {
      for (;;) {
        // A pump already running may have looked before the caller's last change: wait for it, then look afresh.
        if (pumping) await pumping;
        const claimed = await tick();
        const waiting = [...calls].filter(([, s]) => !s.timedOut).map(([p]) => p);
        if (!claimed && !waiting.length) return;
        await Promise.all(waiting);
      }
    },
    stop: async ({ timeoutMs = limits.stopWaitMs } = {}) => {
      stopped = true;
      await pumping;
      await beating;
      let bound: NodeJS.Timeout | undefined;
      const waiting = [...calls].filter(([, s]) => !s.timedOut).map(([p]) => p);
      const gaveUp = await Promise.race([Promise.all(waiting).then(() => false), new Promise<boolean>((ok) => (bound = setTimeout(() => ok(true), timeoutMs)))]);
      clearTimeout(bound);
      // Calls still running are told to stop, and their leases are left to run out: their events are delivered again.
      for (const s of calls.values()) {
        s.stopRenewing();
        s.abort.abort(new Error("the consumers role is stopping"));
      }
      if (gaveUp || calls.size) logger.warn({ running: calls.size, timeoutMs }, "event consumers stopped with calls still running; their events will be delivered again");
    },
  };
}

/**
 * The `consumers` role. With no consumer registered it stays up and idle until stopped: no query, no polling, only a
 * timer that never fires so that the process does not end (and a restart-always policy does not start it again and
 * again). Otherwise it delivers until stopped, and a promise rejection a handler leaves unhandled is logged instead of
 * ending the process (a rejection the handler returns, or a throw, fails that attempt: retried, then parked).
 */
export async function runConsumers(): Promise<(opts?: { timeoutMs?: number }) => Promise<void>> {
  const names = eventConsumers().map((c) => c.name);
  if (!names.length) {
    logger.info("no event consumers are registered; the consumers role has nothing to do and stays idle until it is stopped");
    const idle = setInterval(() => {}, 2 ** 31 - 1);
    return async () => clearInterval(idle);
  }
  const onRejection = (reason: unknown) => logger.error({ err: reason }, "an event consumer left a promise rejection unhandled; the process carries on");
  process.on("unhandledRejection", onRejection);
  const runner = createConsumerRunner(names);
  void runner.tick();
  const timer = setInterval(() => void runner.tick(), limits.pollMs);
  logger.info({ consumers: names }, "event consumers started");
  return async (opts) => {
    clearInterval(timer);
    await runner.stop(opts);
    process.off("unhandledRejection", onRejection);
  };
}
