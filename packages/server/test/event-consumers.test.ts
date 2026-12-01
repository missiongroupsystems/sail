import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { currentEventType, OPERATIONS, registerOperations } from "@sail/shared";
import "../src/modules.js";
import { buildApp, type App } from "../src/app.js";
import { withTransaction } from "../src/db/client.js";
import { appendEvent } from "../src/lib/events.js";
import { adminLockKey, consumerErrorText, consumerTestHooks, createConsumerRunner, replayLockKey, runConsumers, setConsumerLimitsForTests } from "../src/consumers/delivery.js";
import { eventConsumers, registerEventConsumer } from "../src/consumers/registry.js";
import { logger } from "../src/logger.js";
import * as pub from "../src/public.js";
import { runAllTasksOnce, workerTasks } from "../src/worker/index.js";
import { fakeConsumer, gate, type FakeConsumer } from "./fixtures/event-consumers/fake.js";
import { api, freshDb, seedMerchant, TEST_SECRETS, type SeededMerchant, type TestDb } from "./helpers.js";

/**
 * Event consumers on a real Postgres: order within a stream, nothing lost or delivered twice at the moments where that
 * could happen (a commit between two reads, enabling mid-traffic, a new outlet, a killed process, two processes),
 * the lease and its fence, the time limit, parking by aggregate and replay, tenancy, pausing, personal data, the
 * Admin operations, and nothing at all when no extension registers a consumer.
 */
let db: TestDb;
let app: App;
let call: ReturnType<typeof api>["call"];
let A: SeededMerchant;
let B: SeededMerchant;
const fakes: FakeConsumer[] = [];
const runners: ReturnType<typeof createConsumerRunner>[] = [];
/** A delivery loop, standing for one consumers process; stopped after each test. */
function runner(names: string[]) {
  const r = createConsumerRunner(names);
  runners.push(r);
  return r;
}
/** One pass of a process that then stops, so no tick it started in the background races the rest of the test. */
async function drainOnce(names: string[]) {
  const r = createConsumerRunner(names);
  await r.drain();
  await r.stop();
}
const BD = { cutoff: "04:00", timeZone: "Asia/Singapore" };
/** The consumers role in a process of its own (`fixtures/event-consumers/child.ts`), with its output collected. */
function spawnChild(env: Record<string, string> = {}) {
  const child = spawn(process.execPath, ["--import", "tsx", join(import.meta.dirname, "fixtures/event-consumers/child.ts")], {
    cwd: join(import.meta.dirname, ".."),
    env: { PATH: process.env.PATH, NODE_ENV: "test", LOG_LEVEL: "warn", SAIL_ROLE: "consumers", DATABASE_URL: db.url, ...TEST_SECRETS, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const c = { process: child, out: "", err: "", exited: new Promise<{ code: number | null; signal: string | null }>((ok) => child.once("exit", (code, signal) => ok({ code, signal }))) };
  child.stdout.on("data", (d) => (c.out += String(d)));
  child.stderr.on("data", (d) => (c.err += String(d)));
  return c;
}

beforeAll(async () => {
  db = await freshDb({ DB_POOL_MAX: "12", TX_MAX: "8", QUEUE_MAX: "40" });
  app = buildApp();
  call = api(app).call;
  A = await seedMerchant(db.sql, "Alpha");
  B = await seedMerchant(db.sql, "Bravo");
});
afterAll(async () => {
  await db.drop();
});
afterEach(async () => {
  for (const f of fakes) f.settle?.resolve();
  await Promise.all(runners.splice(0).map((r) => r.stop({ timeoutMs: 2_000 })));
  fakes.splice(0).forEach((f) => f.unregister());
  consumerTestHooks.betweenReads = undefined;
  consumerTestHooks.renew = undefined;
  consumerTestHooks.beforePark = undefined;
  setConsumerLimitsForTests(null);
  await db.sql`delete from event_consumer_merchants`;
});

let n = 0;
/** A consumer with a fresh name per test, so tests never share cursors. */
function consumer(types: string[] = ["order.fired", "order.cancelled"]): FakeConsumer {
  const f = fakeConsumer(`ext.t${++n}`, types);
  fakes.push(f);
  return f;
}
function append(m: { merchantId: string }, outletId: string | null, type: string, aggregateId: string = randomUUID()) {
  return withTransaction(() => appendEvent({ merchantId: m.merchantId, outletId, type, aggregate: { kind: "order", id: aggregateId }, operationId: "test", correlationId: randomUUID(), businessDay: BD }));
}
async function enable(m: SeededMerchant, name: string) {
  const r = await call<{ data: unknown }>("POST", `/v1/event-consumers/${name}/enable`, { token: m.admin.token, body: {} });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
}
const cursor = async (name: string, outletId: string | null) =>
  (await db.sql<{ last_seq: number; attempts: number; lease_token: string | null; leased_until: Date | null; last_error: string | null }[]>`select last_seq, attempts, lease_token, leased_until, last_error from event_consumer_cursors where consumer = ${name} and outlet_id is not distinct from ${outletId}`)[0];
const seqs = (f: FakeConsumer) => f.calls.map((c) => c.event.seq);
/** The lease runs out, as when the process holding it died: its time is moved back, not waited for. */
const leaseRunsOut = (name: string) => db.sql`update event_consumer_cursors set leased_until = now() - interval '1 second' where consumer = ${name} and lease_token is not null`;
/** A retry's wait passes. */
const backoffPasses = (name: string) => db.sql`update event_consumer_cursors set next_attempt_at = now() where consumer = ${name}`;
const until = async (what: string, ok: () => Promise<boolean> | boolean, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
};

describe("registering a consumer", () => {
  it("refuses an unknown event type at start-up, naming it", async () => {
    expect(() => registerEventConsumer({ name: "ext.bad", types: ["order.fired", "order.exploded"], handle: async () => {} })).toThrow(/"order\.exploded" is not a Sail event type/);
    const role = process.env.SAIL_ROLE;
    process.env.SAIL_ROLE = "consumers";
    try {
      await expect(pub.startServer({ modules: [async () => void pub.registerEventConsumer({ name: "ext.bad2", types: ["no.such_type"], handle: async () => {} })] })).rejects.toThrow(/no\.such_type/);
    } finally {
      process.env.SAIL_ROLE = role;
    }
    expect(eventConsumers().map((c) => c.name)).not.toContain("ext.bad2");
  });

  it("refuses a name without a prefix, a name taken, and no types", () => {
    expect(() => registerEventConsumer({ name: "stock", types: ["order.fired"], handle: async () => {} })).toThrow(/prefixed/);
    const f = consumer();
    expect(() => registerEventConsumer({ name: f.name, types: ["order.fired"], handle: async () => {} })).toThrow(/already registered/);
    expect(() => registerEventConsumer({ name: "ext.none", types: [], handle: async () => {} })).toThrow(/no event types/);
  });

  it("refuses the names of an object's own members (constructor, toString, __proto__, hasOwnProperty) as event types", () => {
    for (const t of ["constructor", "toString", "__proto__", "hasOwnProperty", "valueOf"]) {
      expect(() => registerEventConsumer({ name: "ext.proto", types: [t], handle: async () => {} }), t).toThrow(/is not a Sail event type/);
      expect(currentEventType(t), t).toBeNull();
    }
    expect(eventConsumers().map((c) => c.name)).not.toContain("ext.proto");
  });
});

describe("with no consumer registered", () => {
  it("the consumers role does nothing: no query, no connection, no row, and event writes are unchanged", async () => {
    expect(eventConsumers()).toEqual([]);
    const listeners = process.listenerCount("unhandledRejection");
    const stop = await runConsumers();
    expect(process.listenerCount("unhandledRejection")).toBe(listeners);
    await append(A, A.outletId, "order.fired");
    // Delivery's own connections (application_name sail-consumers) were never opened.
    expect(await db.sql`select 1 from pg_stat_activity where datname = current_database() and application_name = 'sail-consumers'`).toHaveLength(0);
    await stop();
    const rows = await db.sql`select 1 from event_consumer_merchants union all select 1 from event_consumer_cursors union all select 1 from event_consumer_parked`;
    expect(rows).toHaveLength(0);
    // The Admin list answers with nothing and reads no consumer table.
    const r = await call<{ data: unknown[] }>("GET", "/v1/event-consumers", { token: A.admin.token });
    expect(r.body.data).toEqual([]);
  });

  it("the role stays up and idle, holding one timer and nothing else, until it is stopped", async () => {
    // The timers the role itself makes, told apart by where they are made: counting every timer in the process would
    // also count (or miss) the test run's own, which come and go meanwhile.
    const made: { kind: string; handle: unknown }[] = [];
    const fromRole = () => /consumers[\\/]delivery\.ts/.test(new Error().stack ?? "");
    const realInterval = globalThis.setInterval;
    const realTimeout = globalThis.setTimeout;
    const interval = vi.spyOn(globalThis, "setInterval").mockImplementation(((...a: Parameters<typeof setInterval>) => {
      const handle = realInterval(...a);
      if (fromRole()) made.push({ kind: "interval", handle });
      return handle;
    }) as typeof setInterval);
    const timeout = vi.spyOn(globalThis, "setTimeout").mockImplementation(((...a: Parameters<typeof setTimeout>) => {
      const handle = realTimeout(...a);
      if (fromRole()) made.push({ kind: "timeout", handle });
      return handle;
    }) as typeof setTimeout);
    const cleared = vi.spyOn(globalThis, "clearInterval");
    try {
      const stop = await runConsumers();
      // Something must keep the process running, or it ends at once and a restart-always policy starts it again and again.
      expect(made.map((m) => m.kind)).toEqual(["interval"]);
      expect((made[0]!.handle as NodeJS.Timeout).hasRef()).toBe(true);
      expect(await db.sql`select 1 from pg_stat_activity where datname = current_database() and application_name = 'sail-consumers'`).toHaveLength(0);
      await stop();
      expect(cleared).toHaveBeenCalledWith(made[0]!.handle);
      expect(made).toHaveLength(1);
    } finally {
      interval.mockRestore();
      timeout.mockRestore();
      cleared.mockRestore();
    }
  });

  it("as a process of its own, stays up until SIGTERM, then stops cleanly", async () => {
    const child = spawnChild({ FAKE_CONSUMER_MODE: "none", LOG_LEVEL: "info" });
    await until(`the child to start (${child.err})`, () => child.out.includes("STILL RUNNING") || child.process.exitCode !== null, 30_000);
    expect(child.out).toContain("STILL RUNNING");
    child.process.kill("SIGTERM");
    const exit = await child.exited;
    expect(child.out).not.toContain("EXITED BY ITSELF");
    expect(child.out).toMatch(/nothing to do/);
    expect(child.out).toMatch(/"signal":"SIGTERM".*shutting down/);
    expect(exit).toEqual({ code: 0, signal: null });
  });

  it("starts and stops the consumers role cleanly", async () => {
    const role = process.env.SAIL_ROLE;
    process.env.SAIL_ROLE = "consumers";
    try {
      const started = await pub.startServer();
      await started.stop();
    } finally {
      process.env.SAIL_ROLE = role;
      const { closePool } = await import("../src/db/client.js");
      await closePool();
    }
  });
});

describe("the worker role", () => {
  it("runs no consumer: its tasks never touch a cursor", async () => {
    const f = consumer();
    await enable(A, f.name);
    await append(A, A.outletId, "order.fired");
    expect(workerTasks().filter((t) => /consumer/.test(t))).toEqual([]);
    await runAllTasksOnce().catch(() => undefined);
    expect(f.calls).toHaveLength(0);
    expect((await cursor(f.name, A.outletId))!.attempts).toBe(0);
  });
});

describe("order and completeness", () => {
  it("under concurrent appends at one outlet, a reader never sees seq n+1 without n, and the consumer gets them in order", async () => {
    const f = consumer(["order.fired"]);
    await enable(A, f.name);
    const start = (await cursor(f.name, A.outletId))!.last_seq;
    let stop = false;
    const gaps: string[] = [];
    const reader = (async () => {
      while (!stop) {
        const rows = await db.sql<{ seq: number }[]>`select seq from events where outlet_id = ${A.outletId} and seq > ${start} order by seq`;
        rows.forEach((r, i) => {
          if (r.seq !== start + i + 1) gaps.push(`saw ${r.seq} at position ${i + 1}`);
        });
      }
    })();
    // 40 writers, each holding its transaction open for a moment after it took its number.
    await Promise.all(
      Array.from({ length: 40 }, (_, i) =>
        withTransaction(async (t) => {
          await appendEvent({ merchantId: A.merchantId, outletId: A.outletId, type: "order.fired", aggregate: { kind: "order", id: randomUUID() }, operationId: "test", correlationId: randomUUID(), businessDay: BD });
          await t.sql`select pg_sleep(${(i % 5) / 200})`;
        }),
      ),
    );
    stop = true;
    await reader;
    expect(gaps).toEqual([]);
    await drainOnce([f.name]);
    expect(seqs(f)).toEqual(Array.from({ length: 40 }, (_, i) => start + i + 1));
  });

  it("an event committed between reading the high-water mark and reading the events is delivered, not skipped, by the next claim", async () => {
    const f = consumer(["order.fired"]);
    await append(A, A.outletId, "order.cancelled"); // so the stream has a place when it is enabled, even in a test run alone
    await enable(A, f.name);
    const start = (await cursor(f.name, A.outletId))!.last_seq;
    // Work the consumer does not want: the claim moves the cursor over it to the high-water mark.
    await append(A, A.outletId, "order.cancelled");
    await append(A, A.outletId, "order.cancelled");
    let late: { seq: number } | null = null;
    const claims: number[] = [];
    consumerTestHooks.betweenReads = async (c) => {
      if (c.outlet_id !== A.outletId) return;
      claims.push(c.last_seq);
      if (!late) late = await append(A, A.outletId, "order.fired");
    };
    await drainOnce([f.name]);
    expect(late).not.toBeNull();
    expect(late!.seq).toBe(start + 3);
    // The first claim read the mark (start + 2) before the late event committed, and never read past it: it moved the
    // cursor to the mark. The late event, past the mark, went to the next claim.
    expect(claims).toEqual([start, start + 2]);
    expect(seqs(f)).toEqual([late!.seq]);
    expect((await cursor(f.name, A.outletId))!.last_seq).toBe(late!.seq);
  });

  it("a stream whose claim keeps failing is put back and recorded, so other streams still run", async () => {
    const f = consumer(["order.fired"]);
    await enable(A, f.name);
    const stuck = await append(A, A.outletId, "order.fired");
    const other = await append(A, A.outlet2Id, "order.fired");
    // The stuck stream is the one waiting longest, so it is picked first on every tick.
    await db.sql`update event_consumer_cursors set next_attempt_at = now() - interval '1 hour' where consumer = ${f.name} and outlet_id = ${A.outletId}`;
    consumerTestHooks.betweenReads = async (c) => {
      if (c.outlet_id === A.outletId) throw new Error("canceling statement due to statement timeout");
    };
    await drainOnce([f.name]);
    expect(f.calls.map((c) => c.event.id)).toEqual([other.id]);
    const [c] = await db.sql<{ last_seq: number; last_error: string | null; wait: number }[]>`select last_seq, last_error, extract(epoch from next_attempt_at - now())::float as wait from event_consumer_cursors where consumer = ${f.name} and outlet_id = ${A.outletId}`;
    expect(c!.last_seq).toBe(stuck.seq - 1);
    expect(c!.last_error).toMatch(/claiming.*statement timeout/);
    expect(c!.wait).toBeGreaterThan(1);
    // Once it can be claimed again, it is delivered.
    consumerTestHooks.betweenReads = undefined;
    await backoffPasses(f.name);
    await drainOnce([f.name]);
    expect(f.calls.map((c) => c.event.id)).toEqual([other.id, stuck.id]);
    expect((await cursor(f.name, A.outletId))!.last_error).toBeNull();
  });

  it("a replay whose claim keeps failing does not hold up the streams: its failure is recorded, and after 3 the replay is stopped", async () => {
    setConsumerLimitsForTests({ maxAttempts: 3 });
    const f = consumer(["order.fired"]);
    await enable(A, f.name);
    // A parked event whose event row cannot be read, with a replay asked for: claiming it fails every time.
    const gone = randomUUID();
    await db.sql`insert into event_consumer_parked (consumer, merchant_id, outlet_id, seq, event_id, event_type, aggregate_kind, aggregate_id, attempts, error, replay_requested_at)
      values (${f.name}, ${A.merchantId}, ${A.outletId}, 1, ${gone}, 'order.fired', 'order', ${randomUUID()}, 5, 'downstream outage', now())`;
    const ev = await append(A, A.outletId, "order.fired");
    const run = runner([f.name]);
    await run.tick();
    // The same tick goes on to the streams.
    await until("the stream's event", () => f.calls.length === 1);
    expect(f.calls[0]!.event.id).toBe(ev.id);
    const parked = async () => (await db.sql<{ error: string; replay_requested_at: Date | null }[]>`select error, replay_requested_at from event_consumer_parked where consumer = ${f.name}`)[0]!;
    expect((await parked()).error).toMatch(new RegExp(`claiming the replay failed: parked event ${gone} is not in the event log`));
    expect((await parked()).replay_requested_at).not.toBeNull();
    await until("the replay to be stopped", async () => {
      await run.tick();
      return (await parked()).replay_requested_at === null;
    });
    expect((await parked()).error).toMatch(new RegExp(`replay stopped after 3 failed claims: parked event ${gone} is not in the event log`));
    expect((await cursor(f.name, A.outletId))!.last_seq).toBe(ev.seq);
  });

  it("a replay's failed claims scattered over time do not add up: once a quiet period has passed since the last, the count starts again", async () => {
    // Every failure here comes more than 1 ms after the one before it (each tick makes several round trips).
    setConsumerLimitsForTests({ maxAttempts: 3, replayFailureQuietMs: 1 });
    const f = consumer(["order.fired"]);
    await enable(A, f.name);
    const gone = randomUUID();
    await db.sql`insert into event_consumer_parked (consumer, merchant_id, outlet_id, seq, event_id, event_type, aggregate_kind, aggregate_id, attempts, error, replay_requested_at)
      values (${f.name}, ${A.merchantId}, ${A.outletId}, 1, ${gone}, 'order.fired', 'order', ${randomUUID()}, 5, 'downstream outage', now())`;
    const parked = async () => (await db.sql<{ error: string; replay_requested_at: Date | null }[]>`select error, replay_requested_at from event_consumer_parked where consumer = ${f.name}`)[0]!;
    const run = runner([f.name]);
    // Each tick fails to claim the replay once: 6 failures, twice the maximum.
    for (let i = 0; i < 6; i++) await run.tick();
    expect((await parked()).replay_requested_at).not.toBeNull();
    expect((await parked()).error).toMatch(/^claiming the replay failed: /);
  });

  it("a replay that cannot take its locks in this pass does not hold up another merchant's replay", async () => {
    setConsumerLimitsForTests({ maxAttempts: 1, backoffBaseMs: 0 });
    const f = consumer(["order.fired"]);
    await enable(A, f.name);
    await enable(B, f.name);
    const [X, Y] = [randomUUID(), randomUUID()];
    f.failAggregates.add(X).add(Y);
    // A's event is parked first, so its replay is the lowest parked id across both merchants.
    await append(A, A.outletId, "order.fired", X);
    await drainOnce([f.name]);
    await append(B, B.outletId, "order.fired", Y);
    await drainOnce([f.name]);
    f.failAggregates.clear();
    for (const m of [A, B]) {
      const r = await call("POST", `/v1/event-consumers/${f.name}/replay`, { token: m.admin.token, body: { reason: "Downstream is back" } });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    }
    const calls = (aggregate: string) => f.calls.filter((c) => c.event.aggregate.id === aggregate).length;
    // Another session holds A's replay lock (another process recording a replay for A, say).
    await db.sql.begin(async (t) => {
      await t`select pg_advisory_xact_lock(hashtextextended(${replayLockKey(f.name, A.merchantId)}, 0))`;
      const run = runner([f.name]);
      await until("B's replay", async () => {
        await run.tick();
        return calls(Y) === 2;
      }, 3_000);
      expect(calls(X)).toBe(1);
    });
    await drainOnce([f.name]);
    expect(calls(X)).toBe(2);
  });

  it("crosses a long run of events it does not want in bounded steps, one claim per step", async () => {
    setConsumerLimitsForTests({ scanStep: 3 });
    const f = consumer(["order.fired"]);
    await enable(A, f.name);
    const start = (await cursor(f.name, A.outletId))!.last_seq;
    for (let i = 0; i < 7; i++) await append(A, A.outletId, "order.cancelled");
    const fired = await append(A, A.outletId, "order.fired");
    const seen: number[] = [];
    consumerTestHooks.betweenReads = async (c) => {
      if (c.outlet_id === A.outletId) seen.push(Number(c.last_seq));
    };
    await drainOnce([f.name]);
    expect(seen).toEqual([start, start + 3, start + 6]);
    expect(seqs(f)).toEqual([fired.seq]);
    expect((await cursor(f.name, A.outletId))!.last_seq).toBe(fired.seq);
  });

  it("only moves the cursor over types the consumer did not ask for", async () => {
    const f = consumer(["order.fired"]);
    await enable(A, f.name);
    await append(A, A.outletId, "order.cancelled");
    const fired = await append(A, A.outletId, "order.fired");
    const last = await append(A, A.outletId, "order.cancelled");
    await drainOnce([f.name]);
    expect(seqs(f)).toEqual([fired.seq]);
    expect((await cursor(f.name, A.outletId))!.last_seq).toBe(last.seq);
  });
});

describe("where a stream starts", () => {
  it("a stream with events when the consumer was enabled starts after them; a new outlet's stream starts at its first event", async () => {
    const f = consumer(["order.fired", "outlet.created"]);
    const before = await append(A, A.outletId, "order.fired");
    await enable(A, f.name);
    expect((await cursor(f.name, A.outletId))!.last_seq).toBe(before.seq);
    const created = await call<{ data: { id: string } }>("POST", "/v1/outlets", { token: A.admin.token, body: { id: randomUUID(), brand_id: A.brandId, name: "Alpha Outlet 3" } });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const outlet3 = created.body.data.id;
    const first = await append(A, outlet3, "order.fired");
    const second = await append(A, outlet3, "order.fired");
    expect(first.seq).toBe(1);
    await drainOnce([f.name]);
    expect(f.calls.filter((c) => c.event.outlet_id === outlet3).map((c) => c.event.seq)).toEqual([first.seq, second.seq]);
    expect(f.calls.map((c) => c.event.id)).not.toContain(before.id);
    // outlet.created is merchant-level, after enabling: delivered too.
    expect(f.calls.filter((c) => c.event.type === "outlet.created").map((c) => c.event.payload)).toEqual([expect.objectContaining({ name: "Alpha Outlet 3" })]);
  });

  it("enabling during traffic neither loses nor duplicates an event", async () => {
    const f = consumer(["order.fired"]);
    let writing = true;
    const written: number[] = [];
    const writers = Array.from({ length: 4 }, async () => {
      while (writing) {
        const e = await withTransaction(async (t) => {
          const ev = await appendEvent({ merchantId: A.merchantId, outletId: A.outlet2Id, type: "order.fired", aggregate: { kind: "order", id: randomUUID() }, operationId: "test", correlationId: randomUUID(), businessDay: BD });
          await t.sql`select pg_sleep(0.003)`;
          return ev;
        });
        written.push(e.seq);
      }
    });
    await until("traffic", () => written.length > 10);
    const committedBefore = Math.max(...written);
    await enable(A, f.name);
    const committedAfterEnable = Math.max(...written);
    await until("more traffic", () => written.length > 40);
    writing = false;
    await Promise.all(writers);
    await drainOnce([f.name]);
    const got = f.calls.filter((c) => c.event.outlet_id === A.outlet2Id).map((c) => c.event.seq);
    const high = Math.max(...written);
    const startedAfter = got[0]! - 1;
    expect(got).toEqual(Array.from({ length: high - startedAfter }, (_, i) => startedAfter + i + 1));
    expect(startedAfter).toBeGreaterThanOrEqual(committedBefore);
    expect(startedAfter).toBeLessThanOrEqual(committedAfterEnable + 4); // at most the writers' transactions in flight
    expect(new Set(got).size).toBe(got.length);
  });
});

describe("where a merchant-level stream starts", () => {
  it("enabling while merchant-level events commit neither loses nor duplicates one", async () => {
    const f = consumer(["brand.updated"]);
    let writing = true;
    const written: number[] = [];
    const writers = Array.from({ length: 4 }, async () => {
      while (writing) {
        const e = await withTransaction(async (t) => {
          const ev = await appendEvent({ merchantId: A.merchantId, outletId: null, type: "brand.updated", aggregate: { kind: "brand", id: A.brandId }, operationId: "test", correlationId: randomUUID(), businessDay: BD });
          await t.sql`select pg_sleep(0.003)`;
          return ev;
        });
        written.push(e.seq);
      }
    });
    await until("traffic", () => written.length > 10);
    const committedBefore = Math.max(...written);
    await enable(A, f.name);
    const start = (await cursor(f.name, null))!.last_seq;
    await until("more traffic", () => written.length > 40);
    writing = false;
    await Promise.all(writers);
    await drainOnce([f.name]);
    const got = f.calls.filter((c) => c.event.outlet_id === null).map((c) => c.event.seq);
    expect(start).toBeGreaterThanOrEqual(committedBefore);
    // Exactly the events after the start, each once, in order; none at or before it.
    expect(got).toEqual(written.filter((x) => x > start).sort((a, b) => a - b));
    expect(got.length).toBeGreaterThan(0);
  });
});

describe("leases", () => {
  it("delivers again after the process handling an event is killed (at least once)", async () => {
    const f = consumer(["order.fired"]); // stands for the same consumer in this process, under its own name
    f.unregister();
    const g = fakeConsumer("ext.fake", ["order.fired"]);
    fakes.push(g);
    await enable(A, "ext.fake");
    const ev = await append(A, A.outletId, "order.fired");
    const child = spawnChild();
    try {
      await until(`the child to handle the event (${child.err})`, () => child.out.includes(`HANDLING ${ev.id} 1`), 30_000);
    } finally {
      child.process.kill("SIGKILL");
    }
    await child.exited;
    const held = (await cursor("ext.fake", A.outletId))!;
    expect(held.lease_token).not.toBeNull();
    expect(held.last_seq).toBe(ev.seq - 1);
    // While the lease holds, nobody else takes the event.
    await drainOnce(["ext.fake"]);
    expect(g.calls).toHaveLength(0);
    await leaseRunsOut("ext.fake");
    await drainOnce(["ext.fake"]);
    expect(g.calls.map((c) => [c.event.id, c.event.attempt])).toEqual([[ev.id, 2]]);
    expect((await cursor("ext.fake", A.outletId))!.last_seq).toBe(ev.seq);
  });

  it("parks an event whose attempts never report an outcome (the handler ends its process), without calling the handler again; the stream moves on", async () => {
    setConsumerLimitsForTests({ maxAttempts: 2 });
    const g = fakeConsumer("ext.fake", ["order.fired"]);
    fakes.push(g);
    await enable(A, "ext.fake");
    const poison = await append(A, A.outletId, "order.fired");
    const next = await append(A, A.outletId, "order.fired");
    // Two processes in turn take the event and die inside the handler: no outcome is ever recorded.
    for (const attempt of [1, 2]) {
      const child = spawnChild({ FAKE_CONSUMER_MODE: "exit" });
      const exit = await child.exited;
      expect(child.out, child.err).toContain(`HANDLING ${poison.id} ${attempt}`);
      expect(exit.code).toBe(3);
      expect((await cursor("ext.fake", A.outletId))!).toMatchObject({ last_seq: poison.seq - 1, attempts: attempt });
      await leaseRunsOut("ext.fake");
    }
    // The next claim would be a third attempt, past the maximum: the event is parked without a call, and the stream moves on.
    await drainOnce(["ext.fake"]);
    expect(g.calls.map((c) => c.event.id)).toEqual([next.id]);
    const [p] = await db.sql<{ seq: number; attempts: number; error: string; behind_id: string | null }[]>`select seq, attempts, error, behind_id from event_consumer_parked where consumer = 'ext.fake'`;
    expect(p).toMatchObject({ seq: poison.seq, attempts: 2, behind_id: null });
    expect(p!.error).toMatch(/never reported an outcome/);
    expect((await cursor("ext.fake", A.outletId))!).toMatchObject({ last_seq: next.seq, attempts: 0, lease_token: null });
  });

  it("a replay of an event whose handler ends the process is one attempt: the next process stops the replay, says why, stays up and delivers the rest", async () => {
    setConsumerLimitsForTests({ maxAttempts: 1 });
    const g = fakeConsumer("ext.fake", ["order.fired"]);
    fakes.push(g);
    await enable(A, "ext.fake");
    const X = randomUUID();
    g.failAggregates.add(X);
    const poison = await append(A, A.outletId, "order.fired", X);
    await drainOnce(["ext.fake"]); // parked
    const r = await call("POST", "/v1/event-consumers/ext.fake/replay", { token: A.admin.token, body: { reason: "Try it again", aggregate: { kind: "order", id: X } } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const env = { FAKE_CONSUMER_MODE: "exit-on", FAKE_CONSUMER_EXIT_EVENT: poison.id };
    // The replay's one attempt: the handler ends its process.
    const first = spawnChild(env);
    expect((await first.exited).code, first.err).toBe(3);
    expect(first.out).toContain(`HANDLING ${poison.id} 2`);
    await db.sql`update event_consumer_parked set leased_until = now() - interval '1 second' where consumer = 'ext.fake' and lease_token is not null`;
    // The next process finds that attempt never reported: it stops the replay without calling the handler, and goes on.
    const other = await append(A, A.outlet2Id, "order.fired");
    const second = spawnChild(env);
    try {
      await until(`the other stream's event (${second.err})`, async () => second.out.includes(`HANDLING ${other.id} 1`) && (await cursor("ext.fake", A.outlet2Id))!.last_seq === other.seq, 30_000);
      await until("the replay to be stopped", async () => (await db.sql`select 1 from event_consumer_parked where consumer = 'ext.fake' and replay_requested_at is null`).length === 1);
      expect(second.out).not.toContain(`HANDLING ${poison.id}`);
      expect(second.process.exitCode).toBeNull();
    } finally {
      second.process.kill("SIGKILL");
    }
    await second.exited;
    const [p] = await db.sql<{ error: string; replay_requested_at: Date | null; replayed_at: Date | null; lease_token: string | null; attempts: number }[]>`select error, replay_requested_at, replayed_at, lease_token, attempts from event_consumer_parked where consumer = 'ext.fake'`;
    expect(p).toMatchObject({ replay_requested_at: null, replayed_at: null, lease_token: null, attempts: 2 });
    expect(p!.error).toMatch(/replay.*never reported an outcome/);
    expect(g.calls).toHaveLength(1);
  });

  it("two delivery processes on one stream never deliver it concurrently and deliver each event once", async () => {
    const f = consumer(["order.fired"]);
    await enable(A, f.name);
    const evs = [];
    for (let i = 0; i < 30; i++) evs.push(await append(A, A.outletId, "order.fired"));
    const one = runner([f.name]);
    const two = runner([f.name]);
    await Promise.all([one.drain(), two.drain(), one.drain(), two.drain()]);
    expect(f.maxRunning).toBe(1);
    expect(seqs(f)).toEqual(evs.map((e) => e.seq));
    expect((await cursor(f.name, A.outletId))!.last_seq).toBe(evs.at(-1)!.seq);
  });

  it("a late call from a lost lease cannot move the cursor again or back (fencing)", async () => {
    const f = consumer(["order.fired"]);
    await enable(A, f.name);
    const first = await append(A, A.outletId, "order.fired");
    const second = await append(A, A.outletId, "order.fired");
    const held = gate();
    f.gate = held.promise;
    const one = runner([f.name]);
    await one.tick(); // the first process takes `first` and its call waits at the gate
    await until("the first call", () => f.calls.length === 1);
    await leaseRunsOut(f.name);
    f.gate = null;
    await drainOnce([f.name]); // a second process delivers first and second
    expect(seqs(f)).toEqual([first.seq, first.seq, second.seq]);
    expect((await cursor(f.name, A.outletId))!.last_seq).toBe(second.seq);
    held.open(); // the first call returns late: its update names a seq and token that are no longer there
    const moves = await db.sql<{ n: number }[]>`select count(*)::int as n from event_consumer_cursors where consumer = ${f.name} and last_seq = ${second.seq}`;
    await one.drain();
    await drainOnce([f.name]);
    // Not moved back to `first` (which would hand `second` over again), and not moved twice.
    expect((await cursor(f.name, A.outletId))!.last_seq).toBe(second.seq);
    expect(moves[0]!.n).toBe(1);
    expect(seqs(f)).toEqual([first.seq, first.seq, second.seq]);
    expect(f.calls[1]!.event.attempt).toBe(2);
  });

  it("a late failure on the last attempt, from a claim this process still holds, is fenced out: the cursor and parked events are untouched", async () => {
    setConsumerLimitsForTests({ maxAttempts: 1 });
    const f = consumer(["order.fired"]);
    await enable(A, f.name);
    const first = await append(A, A.outletId, "order.fired");
    const second = await append(A, A.outletId, "order.fired");
    const held = gate();
    f.gate = held.promise;
    const one = runner([f.name]);
    await one.tick(); // its call waits at the gate; its renewal (every 20 s) never runs, so it never learns it lost the lease
    await until("the first call", () => f.calls.length === 1);
    await leaseRunsOut(f.name);
    f.gate = null;
    setConsumerLimitsForTests({ maxAttempts: 2 }); // so the second process may make attempt 2
    await drainOnce([f.name]); // a second process delivers both, and the cursor moves past them
    const after = (await cursor(f.name, A.outletId))!;
    expect(after.last_seq).toBe(second.seq);
    // The first call now fails at its last attempt: unfenced, that would park `first` and move the cursor back to it.
    setConsumerLimitsForTests({ maxAttempts: 1 });
    f.failTimes = 1;
    held.open();
    await one.drain();
    expect(f.calls[0]!.ctx.signal.aborted).toBe(false); // the claim was never marked lost: only the fence stopped it
    expect(await cursor(f.name, A.outletId)).toEqual(after);
    expect(await db.sql`select 1 from event_consumer_parked where consumer = ${f.name}`).toHaveLength(0);
    expect(seqs(f)).toEqual([first.seq, first.seq, second.seq]);
  });

  it("at the default maximum, an event is parked after exactly 5 handler calls", async () => {
    setConsumerLimitsForTests({ backoffBaseMs: 0 });
    const f = consumer(["order.fired"]);
    await enable(A, f.name);
    const ev = await append(A, A.outletId, "order.fired");
    f.failTimes = 100;
    for (let i = 0; i < 7; i++) {
      await drainOnce([f.name]);
      await backoffPasses(f.name);
    }
    expect(f.calls.map((c) => c.event.attempt)).toEqual([1, 2, 3, 4, 5]);
    const [p] = await db.sql<{ seq: number; attempts: number }[]>`select seq, attempts from event_consumer_parked where consumer = ${f.name}`;
    expect(p).toMatchObject({ seq: ev.seq, attempts: 5 });
    expect((await cursor(f.name, A.outletId))!.last_seq).toBe(ev.seq);
  });

  it("one failed renewal followed by a good one keeps the claim: the call goes on and its outcome is recorded", async () => {
    setConsumerLimitsForTests({ leaseMs: 60_000, renewMs: 50 });
    const f = consumer(["order.fired"]);
    await enable(A, f.name);
    const ev = await append(A, A.outletId, "order.fired");
    const held = gate();
    f.gate = held.promise;
    const one = runner([f.name]);
    await one.tick();
    await until("the call", () => f.calls.length === 1);
    const leased = (await cursor(f.name, A.outletId))!;
    let failed = 0;
    consumerTestHooks.renew = async () => {
      if (failed++ === 0) throw new Error("connection reset");
    };
    // A renewal after the failed one goes through: the lease is held again, further out.
    await until("a renewal after the failure", async () => failed > 1 && (await cursor(f.name, A.outletId))!.leased_until!.getTime() > leased.leased_until!.getTime());
    expect(f.calls[0]!.ctx.signal.aborted).toBe(false);
    f.gate = null;
    held.open();
    await one.drain();
    expect((await cursor(f.name, A.outletId))!).toMatchObject({ last_seq: ev.seq, lease_token: null, attempts: 0 });
    expect(f.calls).toHaveLength(1);
  });

  it("when renewing keeps failing until the lease runs out, the call is aborted then, not before, and this process records nothing for it; the event is delivered again", async () => {
    setConsumerLimitsForTests({ leaseMs: 1_000, renewMs: 50 });
    const f = consumer(["order.fired"]);
    await enable(A, f.name);
    const ev = await append(A, A.outletId, "order.fired");
    const held = gate();
    f.gate = held.promise;
    consumerTestHooks.renew = async () => {
      throw new Error("connection reset");
    };
    const one = runner([f.name]);
    const claimedBy = performance.now();
    await one.tick();
    await until("the call", () => f.calls.length === 1);
    const leased = (await cursor(f.name, A.outletId))!;
    await until("the abort", () => f.calls[0]!.ctx.signal.aborted);
    // Not at the first failed renewal (after 50 ms), but once the lease has run out.
    expect(performance.now() - claimedBy).toBeGreaterThanOrEqual(1_000);
    expect(String((f.calls[0]!.ctx.signal.reason as Error).message)).toMatch(/lease/);
    consumerTestHooks.renew = undefined;
    // The call then succeeds, but this process no longer counts on its claim: nothing is written for it. (The process
    // stops claiming first, so that it does not itself take the event again once the call settles.)
    await one.stop({ timeoutMs: 10 });
    f.gate = null;
    held.open();
    await until("the call to settle", () => f.running === 0);
    expect((await cursor(f.name, A.outletId))!).toEqual(leased);
    // Once the lease has run out in the database too (its expiry there can be a few ms after this process's), the event
    // is delivered again.
    const again = runner([f.name]);
    await until("the event to be delivered again", async () => {
      await again.tick();
      return f.calls.length === 2 && (await cursor(f.name, A.outletId))!.last_seq === ev.seq;
    });
    expect(f.calls.map((c) => [c.event.seq, c.event.attempt])).toEqual([
      [ev.seq, 1],
      [ev.seq, 2],
    ]);
  });

  it("disabling and enabling again while a call holds a lease: the late outcome changes nothing, and delivery starts afresh", async () => {
    setConsumerLimitsForTests({ renewMs: 50 });
    const f = consumer(["order.fired"]);
    await enable(A, f.name);
    const old = await append(A, A.outletId, "order.fired");
    const held = gate();
    f.gate = held.promise;
    const one = runner([f.name]);
    await one.tick();
    await until("the call", () => f.calls.length === 1);
    expect((await call("POST", `/v1/event-consumers/${f.name}/disable`, { token: A.admin.token, body: { reason: "Reconnecting" } })).status).toBe(200);
    const between = await append(A, A.outletId, "order.fired"); // while disabled: never delivered
    await enable(A, f.name);
    const fresh = (await cursor(f.name, A.outletId))!;
    expect(fresh.last_seq).toBe(between.seq);
    // The old lease went with the old cursor: renewing it finds nothing, so the call is told to stop.
    await until("the abort", () => f.calls[0]!.ctx.signal.aborted);
    f.gate = null;
    held.open();
    await one.drain();
    expect(await cursor(f.name, A.outletId)).toEqual(fresh);
    expect(await db.sql`select 1 from event_consumer_parked where consumer = ${f.name}`).toHaveLength(0);
    const next = await append(A, A.outletId, "order.fired");
    await drainOnce([f.name]);
    expect(f.calls.map((c) => c.event.seq)).toEqual([old.seq, next.seq]);
    expect((await cursor(f.name, A.outletId))!.last_seq).toBe(next.seq);
  });

  it("a call past its time limit is aborted but not retried while it has not settled; when it resolves the event is done", async () => {
    setConsumerLimitsForTests({ handlerMs: 150, leaseMs: 1_000, renewMs: 100 });
    const f = consumer(["order.fired"]);
    await enable(A, f.name);
    const ev = await append(A, A.outletId, "order.fired");
    f.mode = "ignore-abort";
    const one = runner([f.name]);
    await one.tick();
    await until("the time limit", () => f.calls[0]?.ctx.signal.aborted === true);
    await until("the note", async () => /time limit/.test((await cursor(f.name, A.outletId))!.last_error ?? ""));
    // The lease is 1 s long here, but the call has not settled, so this process keeps renewing it: no one takes the event.
    const first = (await cursor(f.name, A.outletId))!.leased_until!.getTime();
    await until("a renewal", async () => (await cursor(f.name, A.outletId))!.leased_until!.getTime() > first);
    await drainOnce([f.name]);
    await one.tick();
    expect(f.calls).toHaveLength(1);
    f.settle!.resolve();
    await until("the cursor", async () => (await cursor(f.name, A.outletId))!.last_seq === ev.seq);
    const done = (await cursor(f.name, A.outletId))!;
    expect(done.lease_token).toBeNull();
    expect(done.last_error).toBeNull();
    await one.stop();
  });

  it("hands the signal to the handler and aborts it at the limit; a hanging handler that honours it is retried", async () => {
    setConsumerLimitsForTests({ handlerMs: 100 });
    const f = consumer(["order.fired"]);
    await enable(A, f.name);
    const ev = await append(A, A.outletId, "order.fired");
    f.mode = "hang";
    const run = runner([f.name]);
    await run.tick();
    await until("the abort to fail the call", async () => (await cursor(f.name, A.outletId))!.lease_token === null);
    expect((await cursor(f.name, A.outletId))!.last_error).toMatch(/time limit/);
    f.mode = "ok";
    await backoffPasses(f.name);
    await run.drain();
    expect(f.calls.map((c) => c.event.attempt)).toEqual([1, 2]);
    expect((await cursor(f.name, A.outletId))!.last_seq).toBe(ev.seq);
  });
});

describe("failures", () => {
  it("retries with backoff, and a handler that throws before returning a promise fails the attempt like a rejection", async () => {
    const f = consumer(["order.fired"]);
    await enable(A, f.name);
    const ev = await append(A, A.outletId, "order.fired");
    f.mode = "throw-sync";
    const run = runner([f.name]);
    await run.drain();
    let c = (await cursor(f.name, A.outletId))!;
    expect([c.attempts, c.last_seq, c.last_error]).toEqual([1, ev.seq - 1, "thrown before a promise"]);
    const wait = (await db.sql<{ s: number }[]>`select extract(epoch from next_attempt_at - now())::float as s from event_consumer_cursors where consumer = ${f.name} and outlet_id = ${A.outletId}`)[0]!.s;
    expect(wait).toBeGreaterThan(1); // 2 s after the first failure
    await run.drain();
    expect(f.calls).toHaveLength(1); // not before its time
    f.mode = "ok";
    f.failTimes = 1;
    await backoffPasses(f.name);
    await run.drain();
    c = (await cursor(f.name, A.outletId))!;
    expect([c.attempts, c.last_error]).toEqual([2, "told to fail"]);
    await backoffPasses(f.name);
    await run.drain();
    expect(f.calls.map((x) => x.event.attempt)).toEqual([1, 2, 3]);
    expect((await cursor(f.name, A.outletId))!.last_seq).toBe(ev.seq);
  });

  it("records the failure whatever the handler rejects with: an object with no prototype, or one whose toString throws", async () => {
    const f = consumer(["order.fired"]);
    await enable(A, f.name);
    f.mode = "reject-with";
    const values: [unknown, RegExp][] = [
      [Object.create(null), /cannot be shown|object/i],
      [{ toString: () => { throw new Error("no text for you"); } }, /cannot be shown|object/i],
      ["a plain string", /^a plain string$/],
      [undefined, /undefined|failed/],
    ];
    for (const [value, text] of values) {
      f.rejectWith = value;
      const ev = await append(A, A.outletId, "order.fired");
      await drainOnce([f.name]);
      const c = (await cursor(f.name, A.outletId))!;
      // The attempt was recorded (the lease let go, a retry waiting), not left to the lease to run out.
      expect([c.last_seq, c.attempts, c.lease_token], String(text)).toEqual([ev.seq - 1, 1, null]);
      expect(c.last_error).toMatch(text);
      f.mode = "ok";
      await backoffPasses(f.name);
      await drainOnce([f.name]);
      expect((await cursor(f.name, A.outletId))!.last_seq).toBe(ev.seq);
      f.mode = "reject-with";
    }
  });

  it("parks an event after its last attempt and parks later events of its aggregate behind it; other orders flow; replay restores the order", async () => {
    setConsumerLimitsForTests({ maxAttempts: 2, backoffBaseMs: 0 });
    const f = consumer(["order.fired", "order.cancelled"]);
    await enable(A, f.name);
    const X = randomUUID();
    const Y = randomUUID();
    f.failAggregates.add(X);
    const x1 = await append(A, A.outletId, "order.fired", X);
    const y1 = await append(A, A.outletId, "order.fired", Y);
    const x2 = await append(A, A.outletId, "order.fired", X);
    const y2 = await append(A, A.outletId, "order.cancelled", Y);
    const x3 = await append(A, A.outletId, "order.cancelled", X);
    await drainOnce([f.name]);
    // x1 twice (then parked), then y1 and y2; x2 and x3 never reach the handler.
    expect(f.calls.map((c) => [c.event.seq, c.event.attempt])).toEqual([
      [x1.seq, 1],
      [x1.seq, 2],
      [y1.seq, 1],
      [y2.seq, 1],
    ]);
    const parked = await db.sql<{ id: string; seq: number; behind_id: string | null; attempts: number; error: string }[]>`select p.id::text, seq, behind_id::text, attempts, error from event_consumer_parked p where consumer = ${f.name} order by p.id`;
    expect(parked.map((p) => p.seq)).toEqual([x1.seq, x2.seq, x3.seq]);
    expect(parked[0]).toMatchObject({ behind_id: null, attempts: 2, error: `fails for ${X}` });
    expect(parked.slice(1).map((p) => p.behind_id)).toEqual([parked[0]!.id, parked[0]!.id]);
    expect((await cursor(f.name, A.outletId))!.last_seq).toBe(x3.seq);

    // The list shows it per stream and by aggregate.
    const list = await call<{ data: { name: string; streams: { outlet_id: string | null; parked: number; behind: number; last_seq: number }[]; parked: { aggregate: { id: string }; events: number; first_seq: number }[] }[] }>("GET", "/v1/event-consumers", { token: A.admin.token });
    const mine = list.body.data.find((c) => c.name === f.name)!;
    expect(mine.streams.find((s) => s.outlet_id === A.outletId)).toMatchObject({ parked: 3, behind: 0, last_seq: x3.seq });
    expect(mine.parked).toEqual([expect.objectContaining({ aggregate: { kind: "order", id: X }, events: 3, first_seq: x1.seq })]);

    // A replay that fails again stops at the first event and leaves the rest parked.
    const r1 = await call("POST", `/v1/event-consumers/${f.name}/replay`, { token: A.admin.token, body: { reason: "Accounting system was down", aggregate: { kind: "order", id: X } } });
    expect(r1.status, JSON.stringify(r1.body)).toBe(200);
    await drainOnce([f.name]);
    expect(f.calls.slice(4).map((c) => c.event.seq)).toEqual([x1.seq]);
    expect((await db.sql`select 1 from event_consumer_parked where consumer = ${f.name} and replayed_at is null`).length).toBe(3);
    expect((await db.sql`select 1 from event_consumer_parked where consumer = ${f.name} and replay_requested_at is not null and replayed_at is null`).length).toBe(0);

    // Fixed: replay delivers x1, x2, x3 in order, and X flows again.
    f.failAggregates.clear();
    const r2 = await call<{ data: { replaying: number } }>("POST", `/v1/event-consumers/${f.name}/replay`, { token: A.admin.token, body: { reason: "Fixed", aggregate: { kind: "order", id: X } } });
    expect(r2.body.data.replaying).toBe(3);
    await drainOnce([f.name]);
    expect(f.calls.slice(5).map((c) => c.event.seq)).toEqual([x1.seq, x2.seq, x3.seq]);
    expect((await db.sql`select 1 from event_consumer_parked where consumer = ${f.name} and replayed_at is null`).length).toBe(0);
    const x4 = await append(A, A.outletId, "order.fired", X);
    await drainOnce([f.name]);
    expect(f.calls.at(-1)!.event.seq).toBe(x4.seq);
    expect(await db.sql`select 1 from event_consumer_parked where consumer = ${f.name} and seq = ${x4.seq}`).toHaveLength(0);
  });

  it("a replay asked for while an event is being parked behind the aggregate replays that event too", async () => {
    setConsumerLimitsForTests({ maxAttempts: 1, backoffBaseMs: 0 });
    const f = consumer(["order.fired"]);
    await enable(A, f.name);
    const X = randomUUID();
    f.failAggregates.add(X);
    const x1 = await append(A, A.outletId, "order.fired", X);
    await drainOnce([f.name]); // parked
    const x2 = await append(A, A.outletId, "order.fired", X);
    await drainOnce([f.name]); // parked behind x1
    f.failAggregates.clear();
    const x3 = await append(A, A.outletId, "order.fired", X);
    // The claim parking x3 has read that no replay is asked for; before it commits, an Admin asks for one.
    let replay: Promise<{ status: number; body: { data: { replaying: number } } }> | null = null;
    let answered = false;
    consumerTestHooks.beforePark = async (seq) => {
      if (seq !== x3.seq) return;
      replay = call<{ data: { replaying: number } }>("POST", `/v1/event-consumers/${f.name}/replay`, { token: A.admin.token, body: { reason: "Ledger back", aggregate: { kind: "order", id: X } } }).finally(() => (answered = true));
      // Either the request finishes now, or it waits for this claim's lock on the aggregate.
      await until("the replay request to finish or wait", async () => answered || (await db.sql`select 1 from pg_locks l join pg_stat_activity a on a.pid = l.pid where a.datname = current_database() and l.locktype = 'advisory' and not l.granted and a.application_name <> 'sail-consumers'`).length > 0);
    };
    await drainOnce([f.name]);
    const r = await replay!;
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    await drainOnce([f.name]);
    expect(f.calls.filter((c) => c.event.attempt > 1 || c.event.seq !== x1.seq).map((c) => c.event.seq)).toEqual([x1.seq, x2.seq, x3.seq]);
    expect(await db.sql`select 1 from event_consumer_parked where consumer = ${f.name} and replayed_at is null`).toHaveLength(0);
    expect(r.body.data.replaying).toBe(3);
  });

  it("a claim that parks an event behind the aggregate while a replay request holds the lock waits for it, and copies the request", async () => {
    setConsumerLimitsForTests({ maxAttempts: 1, backoffBaseMs: 0 });
    const f = consumer(["order.fired"]);
    await enable(A, f.name);
    const X = randomUUID();
    f.failAggregates.add(X);
    const x1 = await append(A, A.outletId, "order.fired", X);
    await drainOnce([f.name]); // parked
    const x2 = await append(A, A.outletId, "order.fired", X);
    await drainOnce([f.name]); // parked behind x1
    f.failAggregates.clear();
    const x3 = await append(A, A.outletId, "order.fired", X);
    const waiting = async (app: "consumers" | "other") =>
      (await db.sql`select 1 from pg_locks l join pg_stat_activity a on a.pid = l.pid where a.datname = current_database() and l.locktype = 'advisory' and not l.granted and (a.application_name = 'sail-consumers') = ${app === "consumers"}`).length;
    // This session holds the consumer's replay lock for the merchant, so the request takes it first and the claim after.
    let replay!: Promise<{ status: number; body: { data: { replaying: number } } }>;
    let drained!: Promise<void>;
    await db.sql.begin(async (t) => {
      await t`select pg_advisory_xact_lock(hashtextextended(${replayLockKey(f.name, A.merchantId)}, 0))`;
      replay = call<{ data: { replaying: number } }>("POST", `/v1/event-consumers/${f.name}/replay`, { token: A.admin.token, body: { reason: "Ledger back", aggregate: { kind: "order", id: X } } });
      await until("the replay request to wait for the lock", async () => (await waiting("other")) === 1);
      drained = drainOnce([f.name]);
      await until("the claim parking x3 to wait for the lock", async () => (await waiting("consumers")) === 1);
    });
    const r = await replay;
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.data.replaying).toBe(2); // x1 and x2: x3 was not parked yet
    await drained;
    await drainOnce([f.name]);
    // x3 was parked with the request copied, so the replay went through it too.
    expect(f.calls.filter((c) => c.event.attempt > 1 || c.event.seq !== x1.seq).map((c) => c.event.seq)).toEqual([x1.seq, x2.seq, x3.seq]);
    expect(await db.sql`select 1 from event_consumer_parked where consumer = ${f.name} and replayed_at is null`).toHaveLength(0);
  });

  it("a replay of every parked event takes one advisory lock, however many aggregates are parked (5,000 here), and completes", async () => {
    const f = consumer(["order.fired"]);
    await enable(A, f.name);
    await db.sql`insert into event_consumer_parked (consumer, merchant_id, outlet_id, seq, event_id, event_type, aggregate_kind, aggregate_id, attempts, error)
      select ${f.name}, ${A.merchantId}, ${A.outletId}, g, gen_random_uuid(), 'order.fired', 'order', gen_random_uuid(), 5, 'downstream outage' from generate_series(1, 5000) g`;
    let replay!: Promise<{ status: number; body: { data: { replaying: number } } }>;
    const locks = await db.sql.begin(async (t) => {
      // One parked row held here, so the request stops at it with every lock it took still held.
      await t`select 1 from event_consumer_parked where consumer = ${f.name} and seq = 2500 for update`;
      replay = call<{ data: { replaying: number } }>("POST", `/v1/event-consumers/${f.name}/replay`, { token: A.admin.token, body: { reason: "Outage over" } });
      let pid = 0;
      await until("the request to wait for the held row", async () => {
        const [a] = await db.sql<{ pid: number }[]>`select pid from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and query ilike '%set replay_requested_at = now()%'`;
        pid = a?.pid ?? 0;
        return pid > 0;
      });
      return (await db.sql<{ advisory: number; all: number }[]>`select count(*) filter (where locktype = 'advisory')::int as advisory, count(*)::int as all from pg_locks where pid = ${pid} and granted`)[0]!;
    });
    expect(locks.advisory).toBe(1);
    expect(locks.all).toBeLessThan(50); // relation locks on the tables and indexes it touches, and its own ids: none per row
    const r = await replay;
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.data.replaying).toBe(5000);
    expect((await db.sql<{ n: number }[]>`select count(*)::int as n from event_consumer_parked where consumer = ${f.name} and replay_requested_at is not null`)[0]!.n).toBe(5000);
  });

  it("an event of the aggregate that arrives while its replay runs is delivered in turn, after the replayed ones", async () => {
    setConsumerLimitsForTests({ maxAttempts: 1, backoffBaseMs: 0 });
    const f = consumer(["order.fired"]);
    await enable(A, f.name);
    const X = randomUUID();
    f.failAggregates.add(X);
    const x1 = await append(A, A.outletId, "order.fired", X);
    await drainOnce([f.name]);
    f.failAggregates.clear();
    await call("POST", `/v1/event-consumers/${f.name}/replay`, { token: A.admin.token, body: { reason: "Again" } });
    const held = gate();
    f.gate = held.promise;
    const run = runner([f.name]);
    await run.tick(); // the replay of x1 waits at the gate
    await until("the replay call", () => f.calls.length === 2);
    const x2 = await append(A, A.outletId, "order.fired", X);
    await drainOnce([f.name]); // the stream parks x2 behind x1, joining the replay
    f.gate = null;
    held.open();
    await run.drain();
    expect(f.calls.map((c) => c.event.seq)).toEqual([x1.seq, x1.seq, x2.seq]);
    expect(await db.sql`select 1 from event_consumer_parked where consumer = ${f.name} and replayed_at is null`).toHaveLength(0);
  });
});

describe("disabling while an event is being parked", () => {
  /**
   * When the event at `seq` is about to be parked, an Admin disables the consumer: the request is sent from another
   * connection, and the delivery transaction goes on once the request waits for a lock it holds (or has answered).
   */
  function disableWhenParking(name: string, seq: number) {
    let disabled: Promise<{ status: number; body: unknown }> | null = null;
    consumerTestHooks.beforePark = async (s) => {
      if (s !== seq || disabled) return;
      let answered = false;
      disabled = call("POST", `/v1/event-consumers/${name}/disable`, { token: A.admin.token, body: { reason: "Switching systems" } }).finally(() => (answered = true));
      await until("the disable request to wait", async () => answered || (await db.sql`select 1 from pg_locks l join pg_stat_activity a on a.pid = l.pid where a.datname = current_database() and not l.granted and a.application_name <> 'sail-consumers'`).length > 0);
    };
    return () => disabled;
  }
  /** Runs delivery and checks that nothing failed on either side (no deadlock), and that the disable removed everything. */
  async function deliverAndDisable(name: string, disabled: () => Promise<{ status: number; body: unknown }> | null) {
    const warn = vi.spyOn(logger, "warn");
    const error = vi.spyOn(logger, "error");
    try {
      await drainOnce([name]);
      const r = await disabled();
      expect(r?.status, JSON.stringify(r?.body)).toBe(200);
      const said = [...warn.mock.calls, ...error.mock.calls].map((c) => JSON.stringify(c)).filter((c) => /deadlock|claiming|outcome failed|delivery failed/.test(c));
      expect(said).toEqual([]);
    } finally {
      warn.mockRestore();
      error.mockRestore();
    }
    expect(await db.sql`select 1 from event_consumer_cursors where consumer = ${name} union all select 1 from event_consumer_parked where consumer = ${name} union all select 1 from event_consumer_merchants where consumer = ${name}`).toHaveLength(0);
  }

  it("at a claim that parks an event behind its aggregate: the disable waits for the claim, and neither fails", async () => {
    setConsumerLimitsForTests({ maxAttempts: 1, backoffBaseMs: 0 });
    const f = consumer(["order.fired"]);
    await enable(A, f.name);
    const X = randomUUID();
    f.failAggregates.add(X);
    await append(A, A.outletId, "order.fired", X);
    await drainOnce([f.name]); // parked
    const x2 = await append(A, A.outletId, "order.fired", X);
    await deliverAndDisable(f.name, disableWhenParking(f.name, x2.seq));
    expect(f.calls).toHaveLength(1);
  });

  it("at a finish that parks an event out of attempts: the disable waits for the finish, and neither fails", async () => {
    setConsumerLimitsForTests({ maxAttempts: 1, backoffBaseMs: 0 });
    const f = consumer(["order.fired"]);
    await enable(A, f.name);
    const ev = await append(A, A.outletId, "order.fired");
    f.failTimes = 1;
    await deliverAndDisable(f.name, disableWhenParking(f.name, ev.seq));
    expect(f.calls).toHaveLength(1);
  });
});

describe("an Admin's pause, resume or disable under way", () => {
  it("is never waited for by a claim or a finish: the consumer is passed over at that merchant, its outcome waits, other merchants go on, and delivery goes on once the request ends", async () => {
    const f = consumer(["order.fired"]);
    await enable(A, f.name);
    await enable(B, f.name);
    await drainOnce([f.name]); // finds every stream
    const first = await append(A, A.outletId, "order.fired");
    const held = gate();
    f.gate = held.promise;
    const run = runner([f.name]);
    await run.tick();
    await until("the first call", () => f.calls.length === 1);
    /** Delivery connections waiting for a lock, in this database. */
    const deliveryWaits = async () => (await db.sql`select 1 from pg_locks l join pg_stat_activity a on a.pid = l.pid where a.datname = current_database() and a.application_name = 'sail-consumers' and not l.granted`).length;
    let waits = 0;
    let second: { id: string; seq: number } | null = null;
    await db.sql.begin(async (t) => {
      // An Admin request part-way through, locked as pause, resume and disable lock: the Admin lock, then the enable row.
      await t`select pg_advisory_xact_lock(hashtextextended(${adminLockKey(f.name, A.merchantId)}, 0))`;
      await t`select 1 from event_consumer_merchants where consumer = ${f.name} and merchant_id = ${A.merchantId} for update`;
      second = await append(A, A.outlet2Id, "order.fired");
      const other = await append(B, B.outletId, "order.fired");
      // The first call settles now: its outcome waits for the request, without waiting on a lock.
      f.gate = null;
      held.open();
      await until("the other merchant's event", async () => {
        await run.tick();
        waits += await deliveryWaits();
        return f.calls.some((c) => c.event.id === other.id);
      });
      for (let i = 0; i < 20; i++) {
        await run.tick();
        waits += await deliveryWaits();
      }
      expect(f.calls.map((c) => c.event.id)).not.toContain(second.id);
      expect((await cursor(f.name, A.outletId))!).toMatchObject({ last_seq: first.seq - 1, attempts: 1 });
    });
    expect(waits).toBe(0);
    // The request has ended: the first outcome is recorded, and the merchant's next event is delivered.
    await until("the merchant's events", async () => {
      await run.tick();
      return f.calls.some((c) => c.event.id === second!.id) && (await cursor(f.name, A.outletId))!.last_seq === first.seq && (await cursor(f.name, A.outlet2Id))!.last_seq === second!.seq;
    });
    expect((await cursor(f.name, A.outletId))!).toMatchObject({ lease_token: null, last_error: null });
  });
});

describe("a handler's error text, which every Admin of the merchant can read", () => {
  it("is shortened to 300 characters", () => {
    expect(consumerErrorText(new Error("x".repeat(5_000)))).toHaveLength(300);
    expect(consumerErrorText(new Error(""))).toBe("failed");
  });

  it("hides query-string values of keys named like a credential", () => {
    const t = consumerErrorText(new Error("GET https://stock.example/v2/items?api_key=AKIA1234SECRET&page=2&access_token=tok_abc.def&client_secret=s3cr3t&password=hunter2&sig=a1b2&X-Amz-Signature=deadbeef&Authorization=xyz failed with 401"));
    for (const secret of ["AKIA1234SECRET", "tok_abc.def", "s3cr3t", "hunter2", "a1b2", "deadbeef", "xyz failed"]) expect(t).not.toContain(secret);
    expect(t).toContain("page=2");
    expect(t).toContain("api_key=[redacted]");
    expect(t).toContain("401");
  });

  it("hides a bearer token, an authorization header and the user and password in a URL", () => {
    const t = consumerErrorText(new Error("request failed: Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig-_x and Basic dXNlcjpwYXNz at https://admin:pa55word@ledger.example:8443/api"));
    for (const secret of ["eyJhbGciOiJIUzI1NiJ9", "dXNlcjpwYXNz", "admin:", "pa55word"]) expect(t).not.toContain(secret);
    expect(t).toContain("ledger.example:8443/api");
  });

  it("hides e-mail addresses and runs of 7 or more digits, such as a phone or card number", () => {
    const t = consumerErrorText(new Error("customer grace.hopper+orders@navy.example (+65 9123 4567, 6591234567, card 4111111111111111) not found; order 123456 seq 42"));
    for (const personal of ["grace.hopper", "navy.example", "9123 4567", "6591234567", "4111111111111111"]) expect(t).not.toContain(personal);
    expect(t).toContain("order 123456 seq 42");
    // An id is not a number: an aggregate's UUID stays readable, even where it has a long run of digits.
    expect(consumerErrorText(new Error("fails for bb86646b-ac5f-42c0-a7e4-70c945127310"))).toBe("fails for bb86646b-ac5f-42c0-a7e4-70c945127310");
  });

  it("is scrubbed where it is stored: the stream's last error and the parked event", async () => {
    setConsumerLimitsForTests({ maxAttempts: 1 });
    const f = consumer(["order.fired"]);
    await enable(A, f.name);
    f.mode = "reject-with";
    f.rejectWith = new Error(`POST https://u:p4ss@acct.example/journal?token=abc123 for ann@shop.example: ${"y".repeat(1_000)}`);
    await append(A, A.outletId, "order.fired");
    await drainOnce([f.name]);
    const [p] = await db.sql<{ error: string }[]>`select error from event_consumer_parked where consumer = ${f.name}`;
    const c = (await cursor(f.name, A.outletId))!;
    for (const text of [p!.error, c.last_error!]) {
      expect(text.length).toBeLessThanOrEqual(300);
      for (const secret of ["p4ss", "abc123", "ann@shop"]) expect(text).not.toContain(secret);
    }
  });
});

describe("who gets what", () => {
  it("each merchant's consumer sees only its own merchant's events; a merchant that has not enabled it gets nothing", async () => {
    const f = consumer(["order.fired", "brand.updated"]);
    await enable(A, f.name);
    const a1 = await append(A, A.outletId, "order.fired");
    const a2 = await withTransaction(() => appendEvent({ merchantId: A.merchantId, outletId: null, type: "brand.updated", aggregate: { kind: "brand", id: A.brandId }, operationId: "test", correlationId: randomUUID(), businessDay: BD }));
    await append(B, B.outletId, "order.fired");
    await drainOnce([f.name]);
    expect(f.calls.map((c) => c.event.id).sort()).toEqual([a1.id, a2.id].sort());
    expect(f.calls.every((c) => c.event.merchant_id === A.merchantId && c.ctx.merchantId === A.merchantId)).toBe(true);
    expect(await db.sql`select 1 from event_consumer_cursors where merchant_id = ${B.merchantId}`).toHaveLength(0);

    await enable(B, f.name);
    const b2 = await append(B, B.outletId, "order.fired");
    await drainOnce([f.name]);
    expect(f.calls.at(-1)!.event).toMatchObject({ id: b2.id, merchant_id: B.merchantId });
    expect(f.calls.at(-1)!.ctx.merchantId).toBe(B.merchantId);
    expect(f.calls).toHaveLength(3);
  });

  it("a paused consumer gets nothing and keeps its place; resumed, it catches up in order", async () => {
    const f = consumer(["order.fired"]);
    await enable(A, f.name);
    expect((await call("POST", `/v1/event-consumers/${f.name}/pause`, { token: A.admin.token, body: {} })).status).toBe(200);
    const e1 = await append(A, A.outletId, "order.fired");
    const e2 = await append(A, A.outletId, "order.fired");
    await drainOnce([f.name]);
    expect(f.calls).toHaveLength(0);
    expect((await call("POST", `/v1/event-consumers/${f.name}/resume`, { token: A.admin.token, body: {} })).status).toBe(200);
    await drainOnce([f.name]);
    expect(seqs(f)).toEqual([e1.seq, e2.seq]);
  });

  it("removes personal data from the events the routes write, and passes free text as typed", async () => {
    const f = consumer(["order.opened", "order.details_updated", "line.added", "line.voided", "staff.created"]);
    await enable(A, f.name);
    const must = async <T>(method: string, path: string, body: unknown, token = A.admin.token) => {
      const r = await call<T>(method, path, { token, body });
      expect(r.status, `${path} ${JSON.stringify(r.body)}`).toBeLessThan(300);
      return r.body;
    };
    const product = randomUUID();
    const menu = randomUUID();
    await must("POST", "/v1/products", { id: product, name: "Set lunch", price: 1200 });
    await must("POST", "/v1/menus", { id: menu, brand_id: A.brandId, name: "M", sections: [{ name: "All", items: [{ product_id: product }] }] });
    await must("POST", "/v1/channel-links", { id: randomUUID(), channel: "pos", outlet_id: A.outletId, brand_id: A.brandId, menu_id: menu });
    // An order with a customer, an address and delivery notes; then its details changed.
    const orderId = randomUUID();
    await must("POST", "/v1/orders", { order_id: orderId, order_type: "delivery", outlet_id: A.outletId, brand_id: A.brandId, customer_ref: { name: "Grace Hopper", mobile: "+6591234567" }, delivery_address: "1 Harbour Road" }, A.cashier.token);
    await must("PATCH", `/v1/orders/${orderId}`, { customer_ref: { name: "Grace B. Hopper", mobile: "+6598765432" }, delivery_address: "2 Harbour Road", delivery_notes: "Gate code 4321", notes: "Ring twice" }, A.cashier.token);
    // A staff action with an approver: a sent line voided by the cashier, with a Manager's PIN and a typed reason.
    const lineId = randomUUID();
    await must("POST", `/v1/orders/${orderId}/lines`, { lines: [{ line_id: lineId, product_id: product, quantity: 1 }] }, A.cashier.token);
    await must("POST", `/v1/orders/${orderId}/fire`, {}, A.cashier.token);
    const grant = await must<{ data: { override_id: string } }>("POST", "/v1/overrides", { action: "lines.void_fired", target_kind: "order_line", target_id: lineId, approver_pin: "222222", outlet_id: A.outletId, args: { quantity: 1 } }, A.cashier.token);
    await must("POST", `/v1/orders/${orderId}/lines/${lineId}/void`, { override_id: grant.data.override_id, quantity: 1, reason_text: "Guest changed mind" }, A.cashier.token);
    await must("POST", "/v1/staff", { id: randomUUID(), name: "Katherine Johnson", role: "server", email: "kj@alpha.test" });
    await drainOnce([f.name]);

    // What the register stored, read from its own log: the personal data is there, as staff see it.
    const stored = await db.sql<{ id: string; type: string; payload: Record<string, unknown>; actor: Record<string, unknown>; approval: Record<string, unknown> | null; reason: { text?: string } | null }[]>`
      select id, type, payload, actor, approval, reason from events where id = any(${f.calls.map((c) => c.event.id)}::uuid[]) order by seq`;
    const byType = (t: string) => stored.filter((e) => e.type === t);
    expect(byType("order.opened")[0]!.payload).toMatchObject({ customer_ref: { name: "Grace Hopper", mobile: "+6591234567" } });
    expect(byType("order.details_updated")[0]!.payload).toMatchObject({ customer_ref: { name: "Grace B. Hopper" }, delivery_address: "2 Harbour Road", delivery_notes: "Gate code 4321", notes: "Ring twice" });
    const voidStored = byType("line.voided")[0]!;
    expect(voidStored.approval).toMatchObject({ approver_id: A.manager.id, approver_name: "Mia Manager" });
    expect(voidStored.actor).toMatchObject({ name: "Cal Cashier" });
    expect(byType("staff.created")[0]!.payload).toMatchObject({ name: "Katherine Johnson" });

    // What the consumer got: the same events, with every one of those removed, and nothing else changed.
    expect(f.calls.map((c) => c.event.id).sort()).toEqual(stored.map((e) => e.id).sort());
    expect(stored.map((e) => e.type).sort()).toEqual(["line.added", "line.voided", "order.details_updated", "order.opened", "staff.created"]);
    const got = (t: string) => f.calls.find((c) => c.event.type === t)!.event;
    const seen = JSON.stringify(f.calls.map((c) => c.event));
    for (const s of ["Grace", "Hopper", "91234567", "98765432", "Harbour", "Katherine", "kj@alpha", "Cal Cashier", "Mia Manager"]) expect(seen).not.toContain(s);
    expect(got("order.opened").payload).not.toHaveProperty("customer_ref");
    expect(got("order.details_updated").payload).not.toHaveProperty("customer_ref");
    expect(got("order.details_updated").payload).not.toHaveProperty("delivery_address");
    expect(got("order.opened").payload).toMatchObject({ order_type: "delivery" });
    expect(got("order.opened").actor).toEqual({ principal_type: "staff", principal_id: A.cashier.id, role: "cashier" });
    expect(got("line.voided").approval).toMatchObject({ approver_id: A.manager.id });
    expect(got("line.voided").approval).not.toHaveProperty("approver_name");
    expect(got("staff.created").payload).not.toHaveProperty("name");
    // Free text people typed passes as typed (docs/extensions.md says to treat it as personal data).
    expect(got("order.details_updated").payload).toMatchObject({ delivery_notes: "Gate code 4321", notes: "Ring twice" });
    expect(got("line.voided").reason).toEqual({ text: "Guest changed mind" });
  });
});

describe("the Admin operations", () => {
  it("are Admin-only, staff-only and not on MCP", () => {
    for (const op of ["event_consumers.list", "event_consumers.enable", "event_consumers.disable", "event_consumers.pause", "event_consumers.resume", "event_consumers.replay"]) {
      expect(OPERATIONS[op]).toMatchObject({ minRole: "admin", principals: ["staff"], mcp: { expose: false, toolsets: [] } });
    }
    expect(OPERATIONS["event_consumers.replay"]!.reasonRequired).toBe(true);
    expect(OPERATIONS["event_consumers.disable"]!.reasonRequired).toBe(true);
    expect(() => registerOperations({ "event_consumers.list": OPERATIONS["event_consumers.list"]! })).toThrow(/already registered/);
  });

  it("refuse a manager and an agent-less cashier, and every path below Admin", async () => {
    const f = consumer();
    for (const token of [A.manager.token, A.cashier.token]) {
      expect((await call("GET", "/v1/event-consumers", { token })).status).toBe(403);
      for (const verb of ["enable", "pause", "resume"]) expect((await call("POST", `/v1/event-consumers/${f.name}/${verb}`, { token, body: {} })).status).toBe(403);
      for (const verb of ["disable", "replay"]) expect((await call("POST", `/v1/event-consumers/${f.name}/${verb}`, { token, body: { reason: "x" } })).status).toBe(403);
    }
  });

  it("enable, pause, resume, replay and disable are audited and evented at merchant level", async () => {
    const f = consumer();
    const name = f.name;
    expect((await call("POST", "/v1/event-consumers/ext.unknown/enable", { token: A.admin.token, body: {} })).status).toBe(404);
    await enable(A, name);
    expect((await call("POST", `/v1/event-consumers/${name}/enable`, { token: A.admin.token, body: {} })).status).toBe(409);
    expect((await call("POST", `/v1/event-consumers/${name}/resume`, { token: A.admin.token, body: {} })).status).toBe(409);
    expect((await call("POST", `/v1/event-consumers/${name}/pause`, { token: A.admin.token, body: {} })).status).toBe(200);
    expect((await call("POST", `/v1/event-consumers/${name}/resume`, { token: A.admin.token, body: {} })).status).toBe(200);
    expect((await call("POST", `/v1/event-consumers/${name}/replay`, { token: A.admin.token, body: {} })).status).toBe(400);
    expect((await call("POST", `/v1/event-consumers/${name}/replay`, { token: A.admin.token, body: { reason: "Nothing there" } })).status).toBe(409);
    // Something parked to replay.
    setConsumerLimitsForTests({ maxAttempts: 1 });
    f.failTimes = 1;
    await append(A, A.outletId, "order.fired");
    await drainOnce([name]);
    const replay = await call<{ events: { type: string }[] }>("POST", `/v1/event-consumers/${name}/replay`, { token: A.admin.token, body: { reason: "Stock system back" } });
    expect(replay.status).toBe(200);
    expect(replay.body.events.map((e) => e.type)).toEqual(["event_consumer.replay_requested"]);
    expect((await call("POST", `/v1/event-consumers/${name}/disable`, { token: A.admin.token, body: {} })).status).toBe(400);
    expect((await call("POST", `/v1/event-consumers/${name}/disable`, { token: A.admin.token, body: { reason: "Stock system retired" } })).status).toBe(200);
    expect((await call("POST", `/v1/event-consumers/${name}/disable`, { token: A.admin.token, body: { reason: "Again" } })).status).toBe(404);
    const audit = await db.sql<{ action: string; reason: string | null; actor_id: string }[]>`select action, reason, actor_id from audit_log where target_kind = 'event_consumer' and target_id = ${name} order by occurred_at, action`;
    expect(audit.map((a) => a.action)).toEqual(["event_consumers.enable", "event_consumers.pause", "event_consumers.resume", "event_consumers.replay", "event_consumers.disable"]);
    expect(audit.find((a) => a.action === "event_consumers.replay")!.reason).toBe("Stock system back");
    expect(audit.every((a) => a.actor_id === A.admin.id)).toBe(true);
    const evs = await db.sql<{ type: string; outlet_id: string | null; reason: { text?: string } | null }[]>`select type, outlet_id, reason from events where merchant_id = ${A.merchantId} and type like 'event_consumer.%' and payload->>'consumer' = ${name} order by seq`;
    expect(evs.map((e) => e.type)).toEqual(["event_consumer.enabled", "event_consumer.paused", "event_consumer.resumed", "event_consumer.replay_requested", "event_consumer.disabled"]);
    expect(evs.every((e) => e.outlet_id === null)).toBe(true);
    expect(evs[3]!.reason).toEqual({ text: "Stock system back" });
    // Disabling removed its place and its parked events.
    expect(await db.sql`select 1 from event_consumer_cursors where consumer = ${name} union all select 1 from event_consumer_parked where consumer = ${name}`).toHaveLength(0);
  });

  it("disable needs a reason and records how many streams were behind, by how many events, and how many parked events it dropped", async () => {
    setConsumerLimitsForTests({ maxAttempts: 1 });
    const f = consumer(["order.fired"]);
    await enable(A, f.name);
    f.failTimes = 1;
    await append(A, A.outletId, "order.fired");
    await drainOnce([f.name]); // one parked event
    await call("POST", `/v1/event-consumers/${f.name}/pause`, { token: A.admin.token, body: {} });
    for (let i = 0; i < 3; i++) await append(A, A.outletId, "order.fired");
    for (let i = 0; i < 2; i++) await append(A, A.outlet2Id, "order.cancelled");
    await drainOnce([f.name]); // paused: nothing is delivered, but a stream new since enabling gets its place
    const list = await call<{ data: { name: string; streams: { behind: number }[] }[] }>("GET", "/v1/event-consumers", { token: A.admin.token });
    const streams = list.body.data.find((c) => c.name === f.name)!.streams;
    const behind = { streams: streams.filter((x) => x.behind > 0).length, events: streams.reduce((n, x) => n + x.behind, 0) };
    expect(behind.streams).toBeGreaterThanOrEqual(2);
    expect(behind.events).toBeGreaterThanOrEqual(5);
    expect((await call("POST", `/v1/event-consumers/${f.name}/disable`, { token: A.admin.token, body: {} })).status).toBe(400);
    const r = await call<{ events: { id: string }[] }>("POST", `/v1/event-consumers/${f.name}/disable`, { token: A.admin.token, body: { reason: "Moving to another stock system" } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const want = { streams_behind: behind.streams, events_behind: behind.events, parked_dropped: 1 };
    const [audit] = await db.sql<{ reason: string; details: Record<string, unknown> }[]>`select reason, details from audit_log where action = 'event_consumers.disable' and target_id = ${f.name}`;
    expect(audit).toMatchObject({ reason: "Moving to another stock system", details: want });
    const [ev] = await db.sql<{ payload: Record<string, unknown>; reason: { text: string } }[]>`select payload, reason from events where id = ${r.body.events[0]!.id}`;
    expect(ev).toMatchObject({ payload: { consumer: f.name, ...want }, reason: { text: "Moving to another stock system" } });
  });

  it("refuse enabling to an Admin limited to some outlets, since it covers them all", async () => {
    const f = consumer();
    await db.sql`update staff set outlet_ids = ${[A.outletId]} where id = ${A.admin.id}`;
    try {
      const r = await call<{ error: { message: string } }>("POST", `/v1/event-consumers/${f.name}/enable`, { token: A.admin.token, body: {} });
      expect(r.status).toBe(409);
    } finally {
      await db.sql`update staff set outlet_ids = '{}' where id = ${A.admin.id}`;
    }
  });

  it("refuse disable, pause, resume and replay to an Admin limited to some outlets, and change nothing; list says what it hides", async () => {
    setConsumerLimitsForTests({ maxAttempts: 1 });
    const f = consumer(["order.fired"]);
    await enable(A, f.name);
    f.failTimes = 1;
    await append(A, A.outletId, "order.fired"); // parked at outlet 1
    await append(A, A.outlet2Id, "order.cancelled"); // outlet 2's stream moves on
    await drainOnce([f.name]);
    const before = await db.sql`select outlet_id, last_seq from event_consumer_cursors where consumer = ${f.name} order by outlet_id nulls first`;
    const full = await call<{ other_outlets_hidden: boolean; data: { name: string; streams: unknown[] }[] }>("GET", "/v1/event-consumers", { token: A.admin.token });
    expect(full.body.other_outlets_hidden).toBe(false);
    const allStreams = full.body.data.find((c) => c.name === f.name)!.streams.length;
    await db.sql`update staff set outlet_ids = ${[A.outlet2Id]} where id = ${A.admin.id}`;
    try {
      for (const [verb, body] of [["disable", { reason: "Not needed" }], ["pause", {}], ["resume", {}], ["replay", { reason: "Try again" }]] as const) {
        const r = await call<{ message: string; remedy: string }>("POST", `/v1/event-consumers/${f.name}/${verb}`, { token: A.admin.token, body });
        expect(r.status, `${verb} ${JSON.stringify(r.body)}`).toBe(409);
        expect(r.body.message).toMatch(/every outlet and brand/);
        expect(r.body.remedy).toMatch(/Admin who works with every outlet and brand/);
      }
      const limited = await call<{ other_outlets_hidden: boolean; data: { name: string; streams: { outlet_id: string | null }[] }[] }>("GET", "/v1/event-consumers", { token: A.admin.token });
      expect(limited.status).toBe(200);
      expect(limited.body.other_outlets_hidden).toBe(true);
      const mine = limited.body.data.find((c) => c.name === f.name)!;
      expect(mine.streams.length).toBeLessThan(allStreams);
      expect(mine.streams.map((x) => x.outlet_id)).not.toContain(A.outletId);
    } finally {
      await db.sql`update staff set outlet_ids = '{}' where id = ${A.admin.id}`;
    }
    expect(await db.sql`select outlet_id, last_seq from event_consumer_cursors where consumer = ${f.name} order by outlet_id nulls first`).toEqual(before);
    expect(await db.sql`select 1 from event_consumer_parked where consumer = ${f.name} and replayed_at is null and replay_requested_at is null`).toHaveLength(1);
    expect((await db.sql<{ paused: boolean }[]>`select paused from event_consumer_merchants where consumer = ${f.name}`)[0]!.paused).toBe(false);
  });

  it("list shows how far behind each stream is", async () => {
    const f = consumer(["order.fired"]);
    await enable(A, f.name);
    await call("POST", `/v1/event-consumers/${f.name}/pause`, { token: A.admin.token, body: {} });
    await append(A, A.outletId, "order.fired");
    await append(A, A.outletId, "order.cancelled");
    const list = await call<{ data: { name: string; registered: boolean; enabled: boolean; paused: boolean; types: string[]; streams: { outlet_id: string | null; behind: number }[] }[] }>("GET", "/v1/event-consumers", { token: A.admin.token });
    const mine = list.body.data.find((c) => c.name === f.name)!;
    expect(mine).toMatchObject({ registered: true, enabled: true, paused: true, types: ["order.fired"] });
    expect(mine.streams.find((s) => s.outlet_id === A.outletId)!.behind).toBe(2);
  });
});

describe("the consumers role", () => {
  it("shows it is alive: list gives each consumer's last_tick_at, and the log has a line with counts", async () => {
    const f = consumer(["order.fired"]);
    await enable(A, f.name);
    const lastTick = async () => (await call<{ data: { name: string; last_tick_at: string | null }[] }>("GET", "/v1/event-consumers", { token: A.admin.token })).body.data.find((c) => c.name === f.name)!.last_tick_at;
    expect(await lastTick()).toBeNull();
    await append(A, A.outletId, "order.fired");
    const info = vi.spyOn(logger, "info");
    try {
      await drainOnce([f.name]);
      const line = info.mock.calls.find((c) => c[1] === "event consumers alive");
      expect(line?.[0]).toMatchObject({ consumers: [f.name], running: 0, past_time_limit: 0 });
      expect(line?.[0]).toHaveProperty("delivered");
      expect(line?.[0]).toHaveProperty("parked");
    } finally {
      info.mockRestore();
    }
    const at = await lastTick();
    expect(at).not.toBeNull();
    expect(Math.abs(Date.now() - new Date(at!).getTime())).toBeLessThan(60_000);
  });

  it("an Admin request holding a merchant's enable row does not delay delivery: the heartbeat skips that row, and the pump does not wait for it", async () => {
    const f = consumer(["order.fired"]);
    await enable(A, f.name);
    await enable(B, f.name);
    await drainOnce([f.name]); // finds every stream, so that no cursor is written below
    const tickAt = (m: SeededMerchant) => db.sql<{ at: Date | null }[]>`select last_tick_at as at from event_consumer_merchants where consumer = ${f.name} and merchant_id = ${m.merchantId}`.then((r) => r[0]!.at!.getTime());
    const [beforeA, beforeB] = [await tickAt(A), await tickAt(B)];
    const ev = await append(A, A.outletId, "order.fired");
    const run = runner([f.name]);
    // Another session holds B's enable row as pause, resume and disable do, for longer than the lock timeout.
    const ticked = await db.sql.begin(async (t) => {
      await t`select 1 from event_consumer_merchants where consumer = ${f.name} and merchant_id = ${B.merchantId} for update`;
      const start = Date.now();
      await run.tick();
      await until("A's event", () => f.calls.length === 1, 3_000);
      const ms = Date.now() - start;
      await until("the heartbeat", async () => (await tickAt(A)) > beforeA, 3_000);
      return ms;
    });
    expect(ticked).toBeLessThan(2_000);
    expect(f.calls[0]!.event.id).toBe(ev.id);
    // The row held meanwhile was skipped, not waited for.
    expect(await tickAt(B)).toBe(beforeB);
  });

  it("installs a last-resort handler for unhandled rejections while it runs, and delivers on its own", async () => {
    setConsumerLimitsForTests({ pollMs: 50 });
    const f = consumer(["order.fired"]);
    await enable(A, f.name);
    const listeners = process.listenerCount("unhandledRejection");
    const stop = await runConsumers();
    try {
      expect(process.listenerCount("unhandledRejection")).toBe(listeners + 1);
      const ev = await append(A, A.outletId, "order.fired");
      await until("delivery", () => f.calls.some((c) => c.event.id === ev.id));
      // Its own connections, which the role with nothing registered never opens.
      expect((await db.sql`select 1 from pg_stat_activity where datname = current_database() and application_name = 'sail-consumers'`).length).toBeGreaterThan(0);
    } finally {
      await stop();
    }
    expect(process.listenerCount("unhandledRejection")).toBe(listeners);
  });
});
