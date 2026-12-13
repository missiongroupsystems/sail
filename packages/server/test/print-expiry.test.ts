import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import "../src/modules.js";
import { buildApp } from "../src/app.js";
import { withTransaction } from "../src/db/client.js";
import { seedRulesForMerchant } from "../src/services/pricing-rules.js";
import { byOutletInLockOrder, EXPIRED_IDS_NAMED, expireOldJobs, expireOldJobsRun } from "../src/services/printing.js";
import { appendEvent } from "../src/lib/events.js";
import { api, freshDb, pinBusinessDay, seedMerchant, type SeededMerchant, type TestDb, sgSeedRules } from "./helpers.js";

// A relay offline overnight comes back with yesterday's tickets still queued. Past PRINT_JOB_MAX_AGE_HOURS (12 by
// default) a queued job is marked expired, not failed, and no relay is handed it; a reprint asked for later prints.
let db: TestDb;
let A: SeededMerchant;
let call: ReturnType<typeof api>["call"];
let serverPin: string;
let relayToken: string;
const ids = { kitchen: randomUUID(), receipt: randomUUID(), station: randomUUID(), relay: randomUUID(), laksa: randomUUID(), menu: randomUUID(), link: randomUUID(), area: randomUUID(), t1: randomUUID(), t2: randomUUID() };
type Job = { id: string; kind: string; status: string; expired_at: string | null; last_error: string | null; reprint_of: string | null };

const age = (id: string, hours: number) => db.sql`update print_jobs set created_at = now() - make_interval(secs => ${hours * 3600}) where id = ${id}`;
const job = async (id: string) => (await call<{ data: Job[] }>("GET", `/v1/outlets/${A.outletId}/print-jobs?limit=500`, { token: A.admin.token })).body.data.find((j) => j.id === id)!;
const relayJobs = async () => (await call<{ data: Job[] }>("GET", `/v1/relays/${ids.relay}/jobs`, { token: relayToken })).body.data.map((j) => j.id);
const claim = (id: string) => call<{ data: Job; code?: string; message?: string }>("POST", `/v1/relays/${ids.relay}/jobs/${id}/claim`, { token: relayToken, body: {} });

async function sendOrder(tableId: string | null): Promise<{ orderId: string; jobId: string }> {
  const o = await call<{ data: { id: string } }>("POST", "/v1/orders", { token: serverPin, body: tableId ? { order_id: randomUUID(), order_type: "dine_in", table_id: tableId, pax: 2 } : { order_id: randomUUID(), order_type: "takeaway" } });
  await call("POST", `/v1/orders/${o.body.data.id}/lines`, { token: serverPin, body: { lines: [{ line_id: randomUUID(), product_id: ids.laksa, quantity: 1 }] } });
  const fired = await call<{ jobs?: { id: string }[] }>("POST", `/v1/orders/${o.body.data.id}/fire`, { token: serverPin, body: {} });
  expect(fired.status, JSON.stringify(fired.body)).toBe(200);
  const [row] = await db.sql<{ id: string }[]>`select id from print_jobs where order_id = ${o.body.data.id} and kind = 'kitchen'`;
  return { orderId: o.body.data.id, jobId: row!.id };
}

beforeAll(async () => {
  db = await freshDb();
  call = api(buildApp()).call;
  A = await seedMerchant(db.sql, "Alpha");
  await withTransaction(() => seedRulesForMerchant(A.merchantId, sgSeedRules(A)));
  const t = A.admin.token;
  await call("POST", "/v1/products", { token: t, body: { id: ids.laksa, name: "Laksa", price: 1600 } });
  await call("POST", "/v1/menus", { token: t, body: { id: ids.menu, brand_id: A.brandId, name: "M", sections: [{ name: "All", items: [{ product_id: ids.laksa }] }] } });
  await call("POST", "/v1/channel-links", { token: t, body: { id: ids.link, channel: "pos", outlet_id: A.outletId, brand_id: A.brandId, menu_id: ids.menu } });
  await call("POST", "/v1/areas", { token: t, body: { id: ids.area, outlet_id: A.outletId, name: "Main" } });
  for (const [id, name] of [[ids.t1, "1"], [ids.t2, "2"]]) await call("POST", "/v1/tables", { token: t, body: { id, outlet_id: A.outletId, area_id: ids.area, name } });
  await call("POST", "/v1/stations", { token: t, body: { id: ids.station, outlet_id: A.outletId, brand_id: A.brandId, name: "Floor" } });
  expect((await call("POST", "/v1/printers", { token: t, body: { id: ids.kitchen, outlet_id: A.outletId, name: "Kitchen", ip: "10.0.0.1", is_default_kitchen: true } })).status).toBe(201);
  expect((await call("POST", "/v1/printers", { token: t, body: { id: ids.receipt, outlet_id: A.outletId, name: "Receipt", ip: "10.0.0.2", role: "receipt" } })).status).toBe(201);
  const code = await call<{ data: { code: string } }>("POST", `/v1/stations/${ids.station}/pairing-code`, { token: t, body: {} });
  const paired = await call<{ data: { station_token: string } }>("POST", "/v1/stations/pair", { body: { code: code.body.data.code, device_label: "iPad" }, idempotencyKey: null });
  serverPin = (await call<{ data: { session_token: string } }>("POST", "/v1/stations/sessions", { token: paired.body.data.station_token, body: { pin: "222222" } })).body.data.session_token;
  await call("POST", "/v1/relays", { token: t, body: { id: ids.relay, outlet_id: A.outletId, name: "Relay" } });
  const rcode = await call<{ data: { code: string } }>("POST", `/v1/relays/${ids.relay}/pairing-code`, { token: t, body: {} });
  relayToken = (await call<{ data: { relay_token: string } }>("POST", "/v1/relays/pair", { body: { code: rcode.body.data.code }, idempotencyKey: null })).body.data.relay_token;
});
afterAll(async () => db?.drop());

describe("print jobs that were never printed in time", () => {
  let old: { orderId: string; jobId: string };
  let fresh: { orderId: string; jobId: string };

  it("a relay back online is not handed a ticket older than the limit, even before the worker has run", async () => {
    old = await sendOrder(ids.t1);
    fresh = await sendOrder(ids.t2);
    await age(old.jobId, 13);
    await age(fresh.jobId, 11);
    const handed = await relayJobs();
    expect(handed).toContain(fresh.jobId);
    expect(handed).not.toContain(old.jobId);
    const refused = await claim(old.jobId);
    expect(refused.status).toBe(409);
    expect(refused.body.message).toBe("Job is more than 12 hours old, so it is not printed");
    expect((await job(old.jobId)).status).toBe("queued");
  });

  it("the worker marks it expired, not failed, with when and why; a younger job stays queued and prints", async () => {
    const expired = await withTransaction(() => expireOldJobs());
    expect(expired.map((r) => r.id)).toEqual([old.jobId]);
    const j = await job(old.jobId);
    expect(j.status).toBe("expired");
    expect(j.expired_at).toEqual(expect.any(String));
    expect(j.last_error).toBe("Not printed within 12 hours");
    // One event for the outlet's batch, naming the job.
    const [ev] = await db.sql<{ type: string; aggregate_kind: string; payload: { count: number; job_ids: string[] } }[]>`select type, aggregate_kind, payload from events where outlet_id = ${A.outletId} and type = 'print_job.expired'`;
    expect(ev).toMatchObject({ aggregate_kind: "outlet", payload: { count: 1, job_ids: [old.jobId] } });
    expect((await job(fresh.jobId)).status).toBe("queued");
    expect((await claim(fresh.jobId)).status).toBe(200);
    // Once expired it stays so: it is not queued again behind the register's back.
    await expect(db.sql`update print_jobs set status = 'queued' where id = ${old.jobId}`).rejects.toThrow(/print_job_transition: expired -> queued/);
    // Nor rerouted to another printer: a reprint is asked for on purpose instead.
    const rerouted = await call<{ message?: string }>("POST", "/v1/print-jobs/reroute", { token: serverPin, body: { job_ids: [old.jobId], printer_id: ids.receipt } });
    expect(rerouted.status).toBe(409);
    expect(rerouted.body.message).toBe(`Job ${old.jobId} expired before it printed`);
    // Running again changes nothing.
    expect(await withTransaction(() => expireOldJobs())).toEqual([]);
  });

  it("a bill reprinted the next day prints: the reprint is a new job with an age of its own", async () => {
    const bill = await call<{ jobs: { id: string }[] }>("POST", `/v1/orders/${old.orderId}/prebill`, { token: serverPin, body: {} });
    expect(bill.status, JSON.stringify(bill.body)).toBe(200);
    const billJob = bill.body.jobs[0]!.id;
    await age(billJob, 20);
    expect((await withTransaction(() => expireOldJobs())).map((r) => r.id)).toEqual([billJob]);
    const again = await call<{ data: { id: string }[] }>("POST", `/v1/print-jobs/${billJob}/reprint`, { token: serverPin, body: {} });
    expect(again.status, JSON.stringify(again.body)).toBe(201);
    const reprint = again.body.data[0]!.id;
    expect(await withTransaction(() => expireOldJobs())).toEqual([]);
    expect((await job(reprint)).status).toBe("queued");
    expect((await job(reprint)).reprint_of).toBe(billJob);
    expect(await relayJobs()).toContain(reprint);
    expect((await claim(reprint)).status).toBe(200);
  });

  it("the limit is configurable (PRINT_JOB_MAX_AGE_HOURS) and print health counts expired jobs apart from failed ones", async () => {
    const { jobId } = await sendOrder(null);
    await age(jobId, 3);
    expect(await withTransaction(() => expireOldJobs({ hours: 12 }))).toEqual([]);
    expect((await withTransaction(() => expireOldJobs({ hours: 2 }))).map((r) => r.id)).toEqual([jobId]);
    // The report bounds jobs by the outlet's business days (Singapore, cutoff 04:00), not by UTC dates: from 20:00 UTC
    // a job made now is already on tomorrow's business day there. So the range runs from two days back to tomorrow.
    const day = (offset: number) => new Date(Date.now() + offset * 86400_000).toISOString().slice(0, 10);
    const [from, to] = [day(-2), day(1)];
    const health = await call<{ data: { printer_id: string; failed: number; expired: number; late: number }[] }>("GET", `/v1/reports/print-health?outlet_id=${A.outletId}&from=${from}&to=${to}`, { token: A.admin.token });
    expect(health.status).toBe(200);
    // Rows are by printer and relay: add up each printer's.
    const sum = (printer: string, key: "failed" | "expired") => health.body.data.filter((r) => r.printer_id === printer).reduce((n, r) => n + r[key], 0);
    expect(sum(ids.kitchen, "expired")).toBe(2);
    expect(sum(ids.kitchen, "failed")).toBe(0);
    expect(sum(ids.receipt, "expired")).toBe(1);
    expect(sum(ids.receipt, "failed")).toBe(0);
    // The CSV keeps the columns it had before expiry existed, in their places; the new one comes last (S6).
    const csv = await call<string>("GET", `/v1/reports/print-health?outlet_id=${A.outletId}&from=${from}&to=${to}&format=csv`, { token: A.admin.token });
    expect(csv.body.split(/\r?\n/)[0]).toBe("printer_id,printer_name,relay_id,jobs,printed,failed,rerouted,reprints,late,p50_seconds,p95_seconds,expired");
  });
});

describe("expiry at scale, on the database's clock, and the tickets it leaves for staff (review S1-S5)", () => {
  const backlog = async (n: number, hours: number, from?: string) => {
    const [tpl] = from ? [{ id: from }] : await db.sql<{ id: string }[]>`select id from print_jobs where outlet_id = ${A.outletId} limit 1`;
    await db.sql`insert into print_jobs (merchant_id, outlet_id, printer_id, kind, payload, text, document, status, created_at)
      select merchant_id, outlet_id, printer_id, kind, payload, text, document, 'queued', now() - make_interval(secs => ${hours * 3600}) - make_interval(secs => g)
      from print_jobs, generate_series(1, ${n}) g where id = ${tpl!.id}`;
  };
  const queuedOld = async () => (await db.sql<{ n: number }[]>`select count(*)::int as n from print_jobs where status = 'queued' and created_at < now() - interval '12 hours'`)[0]!.n;

  it("a backlog of thousands expires in short batches: a POS write at the same outlet meanwhile waits a moment, not until the end", async () => {
    await backlog(5000, 13);
    const ping = async () => {
      const t0 = performance.now();
      try {
        await withTransaction(() => appendEvent({ merchantId: A.merchantId, outletId: A.outletId, type: "test.ping", aggregate: { kind: "test", id: randomUUID() }, operationId: "test.ping", correlationId: randomUUID() }));
      } catch {
        return Number.POSITIVE_INFINITY; // gave up on the lock (DB_LOCK_TIMEOUT_MS): blocked
      }
      return performance.now() - t0;
    };
    let running = true;
    const run = expireOldJobsRun().finally(() => (running = false));
    const waits: number[] = [];
    while (running) {
      waits.push(await ping());
      await new Promise((r) => setTimeout(r, 10));
    }
    const result = await run;
    // No write waited for the whole backlog: each batch holds the outlet's sequence row only for its own commit.
    expect(waits.length).toBeGreaterThan(0);
    expect(Math.max(...waits)).toBeLessThan(1000);
    expect(result).toMatchObject({ count: 5000, drained: true });
    expect(result.ids).toHaveLength(EXPIRED_IDS_NAMED);
    expect(await queuedOld()).toBe(0);
    // One event per batch for the outlet, not one per job; the counts add up and the ids named are capped.
    const evs = await db.sql<{ payload: { count: number; job_ids: string[] } }[]>`select payload from events where outlet_id = ${A.outletId} and type = 'print_job.expired' and occurred_at > now() - interval '1 minute' and (payload->>'count')::int > 1`;
    expect(evs.reduce((n, e) => n + e.payload.count, 0)).toBe(5000);
    expect(evs.length).toBe(10);
    expect(Math.max(...evs.map((e) => e.payload.job_ids.length))).toBe(EXPIRED_IDS_NAMED);
  }, 60_000);

  it("one run takes a bounded number of batches; the rest drains on the next runs", async () => {
    await backlog(5, 13);
    expect(await expireOldJobsRun({ limit: 2, maxBatches: 2 })).toMatchObject({ count: 4, drained: false });
    expect(await queuedOld()).toBe(1);
    expect(await expireOldJobsRun({ limit: 2, maxBatches: 2 })).toMatchObject({ count: 1, drained: true });
    expect(await queuedOld()).toBe(0);
  });

  it("ages are read on the database's clock, as the relay's fresh-job check reads them: an app clock running ahead expires nothing early", async () => {
    const { jobId } = await sendOrder(null);
    await age(jobId, 11);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 2 * 3600_000 });
    try {
      expect((await withTransaction(() => expireOldJobs())).map((r) => r.id)).not.toContain(jobId);
    } finally {
      vi.useRealTimers();
    }
    expect((await job(jobId)).status).toBe("queued");
    expect(await relayJobs()).toContain(jobId);
  });

  it("expiry keeps the reason already on the job", async () => {
    const { jobId } = await sendOrder(null);
    await db.sql`update print_jobs set last_error = 'claim went stale; re-queued' where id = ${jobId}`;
    await age(jobId, 13);
    await withTransaction(() => expireOldJobs());
    expect((await job(jobId)).last_error).toBe("claim went stale; re-queued. Not printed within 12 hours");
  });

  it("a reason that already ends with a full stop is not given a second one", async () => {
    const { jobId } = await sendOrder(null);
    await db.sql`update print_jobs set last_error = 'Printer out of paper.' where id = ${jobId}`;
    await age(jobId, 13);
    await withTransaction(() => expireOldJobs());
    expect((await job(jobId)).last_error).toBe("Printer out of paper. Not printed within 12 hours");
  });

  it("the outlets' events are appended in outlet id order, so two workers take the outlets' locks in the same order", () => {
    const jobs = [
      { id: "j1", outletId: "c0000000-0000-4000-8000-000000000000" },
      { id: "j2", outletId: "a0000000-0000-4000-8000-000000000000" },
      { id: "j3", outletId: "c0000000-0000-4000-8000-000000000000" },
      { id: "j4", outletId: "b0000000-0000-4000-8000-000000000000" },
    ];
    expect(byOutletInLockOrder(jobs).map(([o, js]) => [o[0], js.map((j) => j.id)])).toEqual([["a", ["j2"]], ["b", ["j4"]], ["c", ["j1", "j3"]]]);
  });

  it("the worker's scan and the reprint check have indexes of their own", async () => {
    const plan = async (q: string) => (await db.sql.begin(async (t) => {
      await t`set local enable_seqscan = off`;
      return t.unsafe(`explain ${q}`);
    })).map((r) => Object.values(r)[0]).join("\n");
    expect(await plan(`select id from print_jobs where status = 'queued' and created_at < now() - interval '12 hours' order by created_at limit 500`)).toContain("print_jobs_queued_created_idx");
    expect(await plan(`select 1 from print_jobs where reprint_of = '${randomUUID()}'`)).toContain("print_jobs_reprint_of_idx");
  });

  it("a kitchen ticket that expired today stays in the back office's list until it is reprinted or the day closes", async () => {
    // The list holds what expired since the current business day began, and the case closes that day: it must not
    // straddle the cutoff.
    pinBusinessDay();
    const late = async () => (await call<{ data: Job[] }>("GET", `/v1/outlets/${A.outletId}/print-jobs?late=true&with_expired=true`, { token: A.admin.token })).body.data.map((j) => j.id);
    const lateForPos = async () => (await call<{ data: Job[] }>("GET", `/v1/outlets/${A.outletId}/print-jobs?late=true`, { token: serverPin })).body.data.map((j) => j.id);
    const { jobId } = await sendOrder(null);
    await age(jobId, 13);
    await withTransaction(() => expireOldJobs());
    expect(await late()).toContain(jobId);
    // The POS alert offers a reroute, which an expired job cannot take, so it is not there.
    expect(await lateForPos()).not.toContain(jobId);
    // Expired on an earlier day: not today's to deal with.
    const { jobId: older } = await sendOrder(null);
    await age(older, 13);
    await withTransaction(() => expireOldJobs());
    await db.sql`update print_jobs set expired_at = now() - interval '3 days' where id = ${older}`;
    expect(await late()).not.toContain(older);
    // Reprinted: it printed after all.
    expect((await call("POST", `/v1/print-jobs/${jobId}/reprint`, { token: serverPin, body: {} })).status).toBe(201);
    expect(await late()).not.toContain(jobId);
    // Another one, then the day is closed: tomorrow's list starts empty.
    const { jobId: third, orderId: thirdOrder } = await sendOrder(null);
    await age(third, 13);
    await withTransaction(() => expireOldJobs());
    expect(await late()).toContain(third);
    const today = (await db.sql<{ business_date: string }[]>`select business_date from orders where id = ${thirdOrder}`)[0]!.business_date;
    await db.sql`insert into business_day_closes (merchant_id, outlet_id, business_date, closed_at, z_report) values (${A.merchantId}, ${A.outletId}, ${today}, now(), '{}'::jsonb)`;
    expect(await late()).not.toContain(third);
  });
});
