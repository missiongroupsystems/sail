import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { freshDb, seedMerchant, type SeededMerchant, type TestDb } from "./helpers.js";

/**
 * Migration 0063 (event consumers). It must leave the events write path as it was (no column, trigger or query on
 * append), wait at most 2 seconds for the events table, and give staff only the writes the Admin operations need.
 */
const file = readFileSync(join(import.meta.dirname, "..", "drizzle", "0063_event_consumers.sql"), "utf8");
const statements = file
  .split("--> statement-breakpoint")
  .map((s) => s.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n").trim())
  .filter(Boolean);

let db: TestDb;
let m: SeededMerchant;
beforeAll(async () => {
  db = await freshDb();
  m = await seedMerchant(db.sql, "Alpha");
});
afterAll(async () => {
  await db.drop();
});

const asStaff = <T>(fn: (t: import("postgres").TransactionSql) => Promise<T>) =>
  db.sql.begin(async (t) => {
    await t`select set_config('app.current_merchant', ${m.merchantId}, true), set_config('app.current_outlets', '*', true), set_config('app.current_brands', '*', true), set_config('app.current_principal', ${m.admin.id}, true), set_config('app.current_principal_type', 'staff', true), set_config('app.current_role', 'admin', true)`;
    await t.unsafe("set local role app_authenticated");
    return fn(t);
  }) as Promise<T>;

describe("migration 0063", () => {
  it("sets a 2 second lock timeout, then builds the events index before it takes any other lock", () => {
    expect(statements[0]).toBe("SET LOCAL lock_timeout = '2s';");
    expect(statements[1]).toMatch(/^CREATE UNIQUE INDEX IF NOT EXISTS "events_merchant_level_seq_uq" ON "events" .*WHERE outlet_id is null;$/);
  });

  it("touches the events table with that index only: no column, trigger or other change on the write path", async () => {
    const onEvents = statements.filter((s) => /"events"|\bevents\b/.test(s.replace(/event_consumer\w*/g, "")));
    expect(onEvents).toEqual([statements[1]]);
    const triggers = await db.sql<{ tgname: string }[]>`select tgname from pg_trigger where tgrelid = 'events'::regclass and not tgisinternal order by 1`;
    expect(triggers.map((t) => t.tgname)).toEqual(["events_append_only", "events_notify"]);
  });

  it("refuses a second merchant-level event at one seq of a merchant, and leaves outlet streams as they were", async () => {
    const ins = (outletId: string | null, seq: number) =>
      db.sql`insert into events (merchant_id, outlet_id, seq, business_date, type, aggregate_kind, aggregate_id, operation_id, actor, correlation_id)
        values (${m.merchantId}, ${outletId}, ${seq}, current_date, 'brand.updated', 'brand', ${randomUUID()}, 'test', '{}'::jsonb, ${randomUUID()})`;
    await ins(null, 900);
    await expect(ins(null, 900)).rejects.toMatchObject({ code: "23505", constraint_name: "events_merchant_level_seq_uq" });
    await ins(m.outletId, 900);
    await ins(m.outlet2Id, 900);
  });

  it("lets staff read every table but move no cursor and park nothing; replay may set only replay_requested_at", async () => {
    await db.sql`insert into event_consumer_merchants (consumer, merchant_id) values ('ext.mig', ${m.merchantId})`;
    await db.sql`insert into event_consumer_cursors (consumer, merchant_id, outlet_id, last_seq) values ('ext.mig', ${m.merchantId}, ${m.outletId}, 0)`;
    await db.sql`insert into event_consumer_parked (consumer, merchant_id, outlet_id, seq, event_id, event_type, aggregate_kind, aggregate_id, attempts, error) values ('ext.mig', ${m.merchantId}, ${m.outletId}, 1, ${randomUUID()}, 'order.opened', 'order', ${randomUUID()}, 5, 'x')`;
    expect(await asStaff((t) => t`select 1 from event_consumer_cursors`)).toHaveLength(1);
    await expect(asStaff((t) => t`update event_consumer_cursors set last_seq = 5`)).rejects.toMatchObject({ code: "42501" });
    await expect(asStaff((t) => t`delete from event_consumer_cursors`)).rejects.toMatchObject({ code: "42501" });
    await expect(asStaff((t) => t`update event_consumer_parked set replayed_at = now()`)).rejects.toMatchObject({ code: "42501" });
    await expect(asStaff((t) => t`insert into event_consumer_parked (consumer, merchant_id, seq, event_id, event_type, aggregate_kind, aggregate_id, attempts, error) values ('ext.mig', ${m.merchantId}, 2, ${randomUUID()}, 'x', 'order', ${randomUUID()}, 0, 'x')`)).rejects.toMatchObject({ code: "42501" });
    expect(await asStaff((t) => t`update event_consumer_parked set replay_requested_at = now() returning id`)).toHaveLength(1);
    // Disabling removes the consumer's cursors and parked events with the enable row.
    await asStaff((t) => t`delete from event_consumer_merchants where consumer = 'ext.mig'`);
    expect(await db.sql`select 1 from event_consumer_cursors where consumer = 'ext.mig' union all select 1 from event_consumer_parked where consumer = 'ext.mig'`).toHaveLength(0);
  });

  it("lets staff set paused but not last_tick_at, which only the consumers role writes (migration 0064)", async () => {
    await db.sql`insert into event_consumer_merchants (consumer, merchant_id) values ('ext.tick', ${m.merchantId})`;
    try {
      expect(await asStaff((t) => t`update event_consumer_merchants set paused = true, updated_at = now() where consumer = 'ext.tick' returning 1`)).toHaveLength(1);
      expect(await asStaff((t) => t`select 1 from event_consumer_merchants where consumer = 'ext.tick' for update`)).toHaveLength(1);
      await expect(asStaff((t) => t`update event_consumer_merchants set last_tick_at = now() where consumer = 'ext.tick'`)).rejects.toMatchObject({ code: "42501" });
      await db.sql`update event_consumer_merchants set last_tick_at = now() where consumer = 'ext.tick'`;
    } finally {
      await db.sql`delete from event_consumer_merchants where consumer = 'ext.tick'`;
    }
  });

  it("gives agents nothing", async () => {
    const grants = await db.sql<{ table_name: string }[]>`select table_name from information_schema.role_table_grants where grantee = 'app_agent' and table_name like 'event_consumer%'`;
    expect(grants).toEqual([]);
  });
});
