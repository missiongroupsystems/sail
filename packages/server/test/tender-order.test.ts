import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import "../src/modules.js";
import { buildApp, type App } from "../src/app.js";
import { api, freshDb, seedMerchant, type SeededMerchant, type TestDb } from "./helpers.js";

/**
 * A payment method's `sort` on a save is its place among the merchant's live methods (0 first). Saving a place
 * renumbers the live methods 0..n-1 in that order, so stored numbers are dense and unique from then on.
 */
let db: TestDb;
let app: App;
let A: SeededMerchant;
let call: ReturnType<typeof api>["call"];
type Tender = { id: string; name: string; sort: number; archived: boolean };
const ids = { cash: randomUUID(), card: randomUUID(), voucher: randomUUID(), room: randomUUID(), old: randomUUID() };

beforeAll(async () => {
  db = await freshDb();
  app = buildApp();
  call = api(app).call;
  A = await seedMerchant(db.sql, "Alpha");
});
afterAll(async () => db.drop());

/** Stored numbers with gaps and a repeat, as imports, the dev seed and archiving leave them. */
beforeEach(async () => {
  await db.sql`delete from tender_types where merchant_id = ${A.merchantId}`;
  const rows: [string, string, number, boolean][] = [
    [ids.cash, "Cash", 0, false],
    [ids.card, "Card", 10, false],
    [ids.old, "Old", 11, true],
    [ids.voucher, "Voucher", 11, false],
    [ids.room, "Room", 11, false],
  ];
  for (const [id, name, sort, archived] of rows) {
    await db.sql`insert into tender_types (id, merchant_id, name, sort, archived_at) values (${id}, ${A.merchantId}, ${name}, ${sort}, ${archived ? new Date() : null})`;
  }
});

const list = async () => {
  const r = await call<{ data: Tender[] }>("GET", "/v1/tender-types?include_archived=true", { token: A.admin.token });
  expect(r.status).toBe(200);
  return r.body.data;
};
const live = async () => (await list()).filter((t) => !t.archived).map((t) => [t.name, t.sort]);
const patch = async (id: string, body: Record<string, unknown>) => {
  const r = await call("PATCH", `/v1/tender-types/${id}`, { token: A.admin.token, body });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};

describe("tender_types: a saved place", () => {
  it("moves a method up and renumbers the live methods 0..n-1", async () => {
    await patch(ids.voucher, { sort: 0 });
    expect(await live()).toEqual([["Voucher", 0], ["Cash", 1], ["Card", 2], ["Room", 3]]);
  });

  it("moves a method down", async () => {
    await patch(ids.cash, { sort: 2 });
    expect(await live()).toEqual([["Card", 0], ["Room", 1], ["Cash", 2], ["Voucher", 3]]);
  });

  it("clamps a place beyond the last to the last", async () => {
    await patch(ids.card, { sort: 99 });
    expect(await live()).toEqual([["Cash", 0], ["Room", 1], ["Voucher", 2], ["Card", 3]]);
  });

  it("changes nothing on an unchanged place", async () => {
    // Card is second (Cash 0, Card 10, Room 11, Voucher 11): saving place 1 leaves every stored number as it was.
    const audits = async () => (await db.sql`select 1 from audit_log where merchant_id = ${A.merchantId} and action = 'tender_types.update'`).length;
    const before = await audits();
    await patch(ids.card, { sort: 1, name: "Card" });
    expect(await live()).toEqual([["Cash", 0], ["Card", 10], ["Room", 11], ["Voucher", 11]]);
    expect(await audits()).toBe(before);
  });

  it("places a new method and leaves an archived one alone", async () => {
    const r = await call("POST", "/v1/tender-types", { token: A.admin.token, body: { name: "House", sort: 1 } });
    expect(r.status).toBe(201);
    expect(await live()).toEqual([["Cash", 0], ["House", 1], ["Card", 2], ["Room", 3], ["Voucher", 4]]);
    expect((await list()).find((t) => t.id === ids.old)?.sort).toBe(11);
  });
});

/** Waits until `n` requests are blocked on a lock (they are queued behind the test's open transaction). */
const blocked = async (n: number) => {
  for (let i = 0; i < 200; i++) {
    const [r] = await db.sql<{ n: number }[]>`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`;
    if (r!.n >= n) return;
    await new Promise((res) => setTimeout(res, 25));
  }
  throw new Error(`fewer than ${n} requests waiting on a lock`);
};
const deadlocks = async () => (await db.sql<{ n: number }[]>`select deadlocks::int as n from pg_stat_database where datname = current_database()`)[0]!.n;

describe("tender_types: saves at the same time", () => {
  /**
   * The test holds Card's row; A moves Card (waits on it), then B moves Voucher. Without one lock taken first, B holds
   * Voucher and waits on Card while A, once released, holds Card and waits on Voucher: a deadlock.
   */
  it("two moves both succeed, the later one on a fresh read, with no deadlock", async () => {
    const before = await deadlocks();
    let a!: Promise<{ status: number }>;
    let b!: Promise<{ status: number }>;
    await db.sql.begin(async (t) => {
      await t`select 1 from tender_types where id = ${ids.card} for update`;
      a = call("PATCH", `/v1/tender-types/${ids.card}`, { token: A.admin.token, body: { sort: 0 } });
      await blocked(1);
      b = call("PATCH", `/v1/tender-types/${ids.voucher}`, { token: A.admin.token, body: { sort: 1 } });
      await blocked(2);
    });
    const [ra, rb] = await Promise.all([a, b]);
    expect([ra.status, rb.status]).toEqual([200, 200]);
    expect(await deadlocks()).toBe(before);
    // A put Card first; B, reading after A committed, put Voucher second among [Card, Cash, Room].
    expect(await live()).toEqual([["Card", 0], ["Voucher", 1], ["Cash", 2], ["Room", 3]]);
  });

  it("a create and a move both succeed and the places stay dense and unique", async () => {
    const before = await deadlocks();
    let a!: Promise<{ status: number }>;
    let b!: Promise<{ status: number }>;
    await db.sql.begin(async (t) => {
      await t`select 1 from tender_types where id = ${ids.room} for update`;
      a = call("PATCH", `/v1/tender-types/${ids.room}`, { token: A.admin.token, body: { sort: 0 } });
      await blocked(1);
      b = call("POST", "/v1/tender-types", { token: A.admin.token, body: { name: "House", sort: 4 } });
      await blocked(2);
    });
    const [ra, rb] = await Promise.all([a, b]);
    expect([ra.status, rb.status]).toEqual([200, 201]);
    expect(await deadlocks()).toBe(before);
    const rows = await live();
    expect(rows.map(([, n]) => n)).toEqual([0, 1, 2, 3, 4]);
    expect(rows[0]).toEqual(["Room", 0]);
    expect(rows[4]).toEqual(["House", 4]);
  });
});

describe("tender_types: restore and archive", () => {
  it("a restored method is placed last among the live ones", async () => {
    await patch(ids.old, { archived: false });
    expect(await live()).toEqual([["Cash", 0], ["Card", 1], ["Room", 2], ["Voucher", 3], ["Old", 4]]);
  });

  it("a restored method takes the place sent with it", async () => {
    await patch(ids.old, { archived: false, sort: 1 });
    expect(await live()).toEqual([["Cash", 0], ["Old", 1], ["Card", 2], ["Room", 3], ["Voucher", 4]]);
  });

  it("an archived method keeps its number and the live ones are not moved", async () => {
    await patch(ids.card, { archived: true, sort: 0 });
    expect(await live()).toEqual([["Cash", 0], ["Room", 11], ["Voucher", 11]]);
    expect((await list()).find((t) => t.id === ids.card)?.sort).toBe(10);
    await patch(ids.card, { sort: 2 });
    expect((await list()).find((t) => t.id === ids.card)?.sort).toBe(10);
  });
});

describe("tender_types: the record of a move", () => {
  it("the event and the audit carry the place stored, not the number sent", async () => {
    const neighbours = async () => (await db.sql`select 1 from audit_log where merchant_id = ${A.merchantId} and action = 'tender_types.update' and target_id <> ${ids.card}`).length;
    const before = await neighbours();
    await patch(ids.card, { sort: 99 });
    const [ev] = await db.sql<{ payload: { sort: number } }[]>`select payload from events where merchant_id = ${A.merchantId} and aggregate_id = ${ids.card} and type = 'tender_type.updated' order by seq desc limit 1`;
    expect(ev!.payload.sort).toBe(3);
    const [au] = await db.sql<{ details: { sort: number } }[]>`select details from audit_log where merchant_id = ${A.merchantId} and target_id = ${ids.card} and action = 'tender_types.update' order by occurred_at desc limit 1`;
    expect(au!.details.sort).toBe(3);
    // Neighbours renumbered around it get no entries of their own.
    expect(await neighbours()).toBe(before);
  });
});
