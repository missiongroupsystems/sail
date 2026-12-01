import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "../src/modules.js";
import { buildApp, type App } from "../src/app.js";
import { withTransaction } from "../src/db/client.js";
import { appendEvent } from "../src/lib/events.js";
import { createConsumerRunner, setConsumerLimitsForTests } from "../src/consumers/delivery.js";
import { logger } from "../src/logger.js";
import { fakeConsumer } from "./fixtures/event-consumers/fake.js";
import { api, freshDb, seedMerchant, TEST_SECRETS, type SeededMerchant, type TestDb } from "./helpers.js";

/**
 * An Admin's pause, resume and disable under constant delivery traffic (docs/extensions.md, "Event consumers"): a
 * downstream outage in which every stream of one consumer at one merchant fails and parks, from several consumers
 * processes at once, so parking (under the per-merchant replay lock) is always busy. Each Admin action must complete,
 * well within the route's lock timeout, every time; and delivery must go on after it.
 */
const LOCK_TIMEOUT_MS = 2_000;
const OUTLETS = 8;
const PROCESSES = 3;
const ROUNDS = 20;
const LIMITS = { maxAttempts: 1, backoffBaseMs: 0, pollMs: 10, inFlight: 8 };

let db: TestDb;
let app: App;
let call: ReturnType<typeof api>["call"];
let A: SeededMerchant;
const outlets: string[] = [];

beforeAll(async () => {
  db = await freshDb({ DB_POOL_MAX: "12", TX_MAX: "8", QUEUE_MAX: "40", DB_LOCK_TIMEOUT_MS: String(LOCK_TIMEOUT_MS) });
  app = buildApp();
  call = api(app).call;
  A = await seedMerchant(db.sql, "Alpha");
  outlets.push(A.outletId);
  for (let i = outlets.length; i < OUTLETS; i++) {
    const r = await call<{ data: { id: string } }>("POST", "/v1/outlets", { token: A.admin.token, body: { id: randomUUID(), brand_id: A.brandId, name: `Alpha Outlet ${i + 10}` } });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    outlets.push(r.body.data.id);
  }
});
afterAll(async () => {
  setConsumerLimitsForTests(null);
  await db.drop();
});

const BD = { cutoff: "04:00", timeZone: "Asia/Singapore" };
const append = (outletId: string) =>
  withTransaction(() => appendEvent({ merchantId: A.merchantId, outletId, type: "order.fired", aggregate: { kind: "order", id: randomUUID() }, operationId: "test", correlationId: randomUUID(), businessDay: BD }));
const parked = async () => (await db.sql<{ n: number }[]>`select count(*)::int as n from event_consumer_parked where consumer = 'ext.fake'`)[0]!.n;
const until = async (what: string, ok: () => Promise<boolean>, ms = 20_000) => {
  const end = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
};
/** Delivery is busy: at least `n` more events parked from now. */
const parking = async (n = 20) => {
  const from = await parked();
  await until("events to park", async () => (await parked()) >= from + n);
};

describe("an Admin's pause, resume and disable under constant parking", () => {
  it(`complete every time, within the lock timeout (${ROUNDS} rounds), and delivery goes on after each`, async () => {
    setConsumerLimitsForTests(LIMITS);
    const level = logger.level;
    logger.level = "error";
    const f = fakeConsumer("ext.fake", ["order.fired"]);
    f.failTimes = Number.MAX_SAFE_INTEGER;
    const local = [createConsumerRunner(["ext.fake"]), createConsumerRunner(["ext.fake"])];
    const children = Array.from({ length: PROCESSES }, () => {
      const child = spawn(process.execPath, ["--import", "tsx", join(import.meta.dirname, "fixtures/event-consumers/child.ts")], {
        cwd: join(import.meta.dirname, ".."),
        env: { PATH: process.env.PATH, NODE_ENV: "test", LOG_LEVEL: "error", SAIL_ROLE: "consumers", DATABASE_URL: db.url, DB_LOCK_TIMEOUT_MS: String(LOCK_TIMEOUT_MS), FAKE_CONSUMER_MODE: "fail", FAKE_CONSUMER_LIMITS: JSON.stringify(LIMITS), ...TEST_SECRETS },
        stdio: ["ignore", "ignore", "pipe"],
      });
      let err = "";
      child.stderr.on("data", (d) => (err += String(d)));
      return { child, err: () => err };
    });
    // The traffic: events at every outlet, all the time.
    let traffic = true;
    const writers = outlets.map(async (o) => {
      while (traffic) await append(o);
    });
    const ticking = setInterval(() => local.forEach((r) => void r.tick()), LIMITS.pollMs);
    const admin = async (verb: string, body: object = {}) => {
      const start = performance.now();
      const r = await call<unknown>("POST", `/v1/event-consumers/ext.fake/${verb}`, { token: A.admin.token, body });
      return { verb, status: r.status, ms: Math.round(performance.now() - start), body: r.body };
    };
    const results: Awaited<ReturnType<typeof admin>>[] = [];
    try {
      expect((await admin("enable")).status).toBe(200);
      for (let round = 0; round < ROUNDS; round++) {
        await parking();
        results.push(await admin("pause"));
        results.push(await admin("resume"));
        await parking();
        results.push(await admin("disable", { reason: "Switching systems" }));
        results.push(await admin("enable"));
      }
      // Delivery goes on after the last Admin action.
      await parking();
    } finally {
      traffic = false;
      clearInterval(ticking);
      await Promise.all(writers);
      await Promise.all(local.map((r) => r.stop({ timeoutMs: 2_000 })));
      for (const c of children) c.child.kill("SIGTERM");
      f.unregister();
      logger.level = level;
      const worst = (v: string) => Math.max(...results.filter((r) => r.verb === v).map((r) => r.ms));
      const failed = results.filter((r) => r.status !== 200);
      console.log(
        `admin actions under parking load: ${results.length} requests, ${failed.length} failed; worst ms: pause ${worst("pause")}, resume ${worst("resume")}, disable ${worst("disable")}, enable ${worst("enable")}`,
        ["pause", "resume", "disable", "enable"].map((v) => `${v}: ${results.filter((r) => r.verb === v).map((r) => r.ms).join(" ")}`),
        failed.slice(0, 3).map((r) => `${r.verb} ${r.status} ${r.ms}ms ${JSON.stringify(r.body).slice(0, 160)}`),
      );
    }
    expect(results.filter((r) => r.status !== 200)).toEqual([]);
    expect(Math.max(...results.map((r) => r.ms))).toBeLessThan(LOCK_TIMEOUT_MS);
  }, 600_000);
});
