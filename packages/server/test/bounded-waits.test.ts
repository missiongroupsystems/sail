import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import "../src/modules.js";
import { buildApp } from "../src/app.js";
import { asSystem, tx, withOwnTransaction, withTransaction } from "../src/db/client.js";
import { logger } from "../src/logger.js";
import { databaseSnapshot } from "../src/middleware/slow-requests.js";
import { businessDayToClose } from "../src/services/business-day.js";
import type { TransactionSql } from "postgres";
import { api, freshDb, seedMerchant, type SeededMerchant, type TestDb } from "./helpers.js";

/**
 * No request waits without end on a lock. The availability-rule delete appends a merchant-level event, which takes the
 * merchant's sequence row lock; with that lock held elsewhere the delete used to wait for as long as the holder kept it,
 * and the back office got no answer (the E-N3 end-to-end hang). Now it is cut off after DB_LOCK_TIMEOUT_MS with a 503,
 * nothing is changed, and the same request succeeds once the lock is free.
 */
let db: TestDb;
let m: SeededMerchant;
let call: ReturnType<typeof api>["call"];
const LOCK_MS = 400;

beforeAll(async () => {
  db = await freshDb({ DB_LOCK_TIMEOUT_MS: String(LOCK_MS), DB_STATEMENT_TIMEOUT_MS: "1500" });
  m = await seedMerchant(db.sql, "Waits");
  call = api(buildApp()).call;
});
afterAll(async () => db.drop());

/** Hold `lockSql` in a transaction on a connection of the test's own until the returned release is called. */
async function hold(lockSql: (t: TransactionSql) => Promise<unknown>) {
  let release!: () => void;
  let locked!: () => void;
  const isLocked = new Promise<void>((r) => (locked = r));
  const done = db.sql.begin(async (t) => {
    await lockSql(t);
    locked();
    await new Promise<void>((r) => (release = r));
  });
  await isLocked;
  return async () => {
    release();
    await done;
  };
}

/** Fails the test, rather than hanging it, when `p` takes longer than `ms`. */
function within<T>(ms: number, p: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<T>((_, reject) => (timer = setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms)));
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

async function newRule() {
  const product = randomUUID();
  expect((await call("POST", "/v1/products", { token: m.admin.token, body: { id: product, name: `Kopi ${product.slice(0, 4)}`, price: 180 } })).status).toBe(201);
  const r = await call<{ data: { id: string } }>("POST", "/v1/availability-rules", { token: m.admin.token, body: { target_kind: "product", target_id: product, start_time: "22:00", end_time: "02:00" } });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.data.id;
}

describe("bounded waits", () => {
  it("an availability-rule delete waiting on the merchant's sequence lock answers 503 and changes nothing; the same request then succeeds", async () => {
    const id = await newRule();
    const release = await hold((t) => t`select 1 from merchant_sequences where merchant_id = ${m.merchantId} for update`);
    const key = randomUUID();
    const started = Date.now();
    let blocked;
    try {
      blocked = await within(5_000, call<{ code: string }>("DELETE", `/v1/availability-rules/${id}`, { token: m.admin.token, body: {}, idempotencyKey: key }));
    } finally {
      await release();
    }
    expect(blocked.status, JSON.stringify(blocked.body)).toBe(503);
    expect(blocked.body.code).toBe("overloaded");
    expect(Date.now() - started).toBeGreaterThanOrEqual(LOCK_MS - 50);
    const list = await call<{ data: { id: string }[] }>("GET", "/v1/availability-rules", { token: m.admin.token });
    expect(list.body.data.map((r) => r.id)).toContain(id);
    const retried = await within(5_000, call("DELETE", `/v1/availability-rules/${id}`, { token: m.admin.token, body: {}, idempotencyKey: key }));
    expect(retried.status, JSON.stringify(retried.body)).toBe(200);
  });

  it("a write waiting on a row lock held outside the API answers 503, for any operation", async () => {
    const id = await newRule();
    const release = await hold((t) => t`select 1 from availability_rules where id = ${id} for update`);
    try {
      const patched = await within(5_000, call<{ code: string }>("PATCH", `/v1/availability-rules/${id}`, { token: m.admin.token, body: { start_time: "21:00" } }));
      expect(patched.status, JSON.stringify(patched.body)).toBe(503);
    } finally {
      await release();
    }
  });

  it("a statement running past the statement timeout is cancelled, and the worker's and own transactions are bounded too", async () => {
    await expect(within(5_000, withTransaction((t) => t.sql`select pg_sleep(3)`))).rejects.toMatchObject({ code: "57014" });
    await expect(within(5_000, withOwnTransaction((t) => t`select pg_sleep(3)`))).rejects.toMatchObject({ code: "57014" });
    const release = await hold((t) => t`select 1 from merchant_sequences where merchant_id = ${m.merchantId} for update`);
    try {
      await expect(within(5_000, withTransaction((t) => t.sql`select 1 from merchant_sequences where merchant_id = ${m.merchantId} for update`))).rejects.toMatchObject({ code: "55P03" });
      await expect(within(5_000, withOwnTransaction((t) => t`select 1 from merchant_sequences where merchant_id = ${m.merchantId} for update`))).rejects.toMatchObject({ code: "55P03" });
    } finally {
      await release();
    }
  });

  it("a lock timeout inside asSystem keeps its own error (55P03), not the aborted transaction's on the role reset", async () => {
    const release = await hold((t) => t`select pg_advisory_xact_lock(4242)`);
    try {
      // Seen from the code that called asSystem, inside the transaction: the reset of the role fails on the aborted
      // transaction (25P02), and must not replace the lock timeout the statement got.
      let seen: string | undefined;
      const outer = await within(
        5_000,
        withTransaction(() => asSystem(() => tx()`select pg_advisory_xact_lock(4242)`).catch((e: { code?: string }) => void (seen = e.code))).then(() => null, (e: { code?: string }) => e.code),
      );
      expect([seen, outer]).toEqual(["55P03", "55P03"]);
    } finally {
      await release();
    }
  });

  it("a lock timeout in the day-to-close probe keeps its own error (55P03), not the aborted transaction's on the brand reset", async () => {
    // Fails if the reset of the brands runs unguarded: on the aborted transaction it fails (25P02), and the code that
    // called businessDayToClose sees that instead of the lock timeout (as asSystem above).
    const release = await hold((t) => t`lock table refunds in access exclusive mode`);
    try {
      let seen: string | undefined;
      await within(
        5_000,
        withTransaction(async () => {
          await tx()`select set_config('app.current_brands', ${m.brandId}, true)`;
          await businessDayToClose(m.merchantId, m.outletId).catch((e: { code?: string }) => void (seen = e.code));
        }).catch(() => null),
      );
      expect(seen).toBe("55P03");
    } finally {
      await release();
    }
  });

  it("a lock timeout in the floor's day-to-close probe answers 503 for a brand-scoped manager, with no unhandled error", async () => {
    // Fails if the reset of the brands runs unguarded: its 25P02 reaches the app's error handler (logged as an unhandled
    // error). The answer is a 503 either way, as postgres.js rejects the transaction with its first error.
    await db.sql`update staff set brand_ids = ${db.sql.array([m.brandId])}::uuid[] where id = ${m.manager.id}`;
    const release = await hold((t) => t`lock table refunds in access exclusive mode`);
    const error = vi.spyOn(logger, "error");
    try {
      const r = await within(5_000, call<{ code: string }>("GET", `/v1/outlets/${m.outletId}/floor`, { token: m.manager.token }));
      expect(r.status, JSON.stringify(r.body)).toBe(503);
      expect(r.body.code).toBe("overloaded");
      expect(error).not.toHaveBeenCalled();
    } finally {
      error.mockRestore();
      await release();
      await db.sql`update staff set brand_ids = '{}' where id = ${m.manager.id}`;
    }
  });

  it("the slow-request snapshot names the session that blocks a waiting one", async () => {
    const release = await hold((t) => t`select 1 from merchant_sequences where merchant_id = ${m.merchantId} for update`);
    try {
      const waiter = withTransaction((t) => t.sql`select 1 from merchant_sequences where merchant_id = ${m.merchantId} for update`).catch(() => undefined);
      // Read until the waiter is seen waiting (it has DB_LOCK_TIMEOUT_MS before it gives up).
      let snap = await databaseSnapshot(db.sql);
      for (let i = 0; i < 20 && !snap.sessions.some((s) => (s.blocked_by as number[]).length > 0); i++) {
        await new Promise((r) => setTimeout(r, 15));
        snap = await databaseSnapshot(db.sql);
      }
      expect(snap.sessions.find((s) => (s.blocked_by as number[]).length > 0), JSON.stringify(snap)).toBeDefined();
      expect(snap.waiting_locks.length).toBeGreaterThan(0);
      await waiter;
    } finally {
      await release();
    }
  });
});
