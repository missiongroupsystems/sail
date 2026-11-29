import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "../src/modules.js";
import { buildApp } from "../src/app.js";
import { withTransaction } from "../src/db/client.js";
import { seedRulesForMerchant } from "../src/services/pricing-rules.js";
import { expireOldJobs } from "../src/services/printing.js";
import { api, freshDb, seedMerchant, type SeededMerchant, type TestDb, sgSeedRules } from "./helpers.js";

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
    const [ev] = await db.sql<{ type: string }[]>`select type from events where aggregate_id = ${old.jobId} and type = 'print_job.expired'`;
    expect(ev?.type).toBe("print_job.expired");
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
    expect(await withTransaction(() => expireOldJobs(new Date(), 12))).toEqual([]);
    expect((await withTransaction(() => expireOldJobs(new Date(), 2))).map((r) => r.id)).toEqual([jobId]);
    const today = new Date().toISOString().slice(0, 10);
    const yesterday = new Date(Date.now() - 2 * 86400_000).toISOString().slice(0, 10);
    const health = await call<{ data: { printer_id: string; failed: number; expired: number; late: number }[] }>("GET", `/v1/reports/print-health?outlet_id=${A.outletId}&from=${yesterday}&to=${today}`, { token: A.admin.token });
    expect(health.status).toBe(200);
    // Rows are by printer and relay: add up each printer's.
    const sum = (printer: string, key: "failed" | "expired") => health.body.data.filter((r) => r.printer_id === printer).reduce((n, r) => n + r[key], 0);
    expect(sum(ids.kitchen, "expired")).toBe(2);
    expect(sum(ids.kitchen, "failed")).toBe(0);
    expect(sum(ids.receipt, "expired")).toBe(1);
    expect(sum(ids.receipt, "failed")).toBe(0);
  });
});
