import { sql } from "drizzle-orm";
import { bigint, bigserial, boolean, foreignKey, index, integer, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { merchants } from "./org.js";

/**
 * Event consumers (docs/extensions.md, "Event consumers"): an extension's server module is handed the register's events
 * in order, by the `consumers` process role. Only an extension registers consumers; with none, these tables stay empty
 * and nothing reads them.
 */

/**
 * One row per consumer a merchant has enabled. Paused: the cursors stay where they are and no handler is called.
 * `last_tick_at`: when a consumers process last looked for this consumer's work (about once a minute while one runs).
 */
export const eventConsumerMerchants = pgTable(
  "event_consumer_merchants",
  {
    consumer: text("consumer").notNull(),
    merchantId: uuid("merchant_id")
      .notNull()
      .references(() => merchants.id, { onDelete: "cascade" }),
    enabledAt: timestamp("enabled_at", { withTimezone: true }).notNull().defaultNow(),
    paused: boolean("paused").notNull().default(false),
    lastTickAt: timestamp("last_tick_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.consumer, t.merchantId] })],
);

/**
 * Where a consumer is in one stream: an outlet's events, or the merchant's merchant-level events (`outlet_id` null).
 * `last_seq` is the last event done (handled, or skipped as a type the consumer did not ask for). `attempts`,
 * `next_attempt_at` and `last_error` belong to the event after it. A lease (`lease_token`, `leased_until`) is held while
 * that event's handler runs; the cursor only moves by an update that names both the seq it expects and the token.
 */
export const eventConsumerCursors = pgTable(
  "event_consumer_cursors",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    consumer: text("consumer").notNull(),
    merchantId: uuid("merchant_id").notNull(),
    outletId: uuid("outlet_id"),
    lastSeq: bigint("last_seq", { mode: "number" }).notNull(),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
    lastError: text("last_error"),
    leaseToken: uuid("lease_token"),
    leasedUntil: timestamp("leased_until", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("event_consumer_cursors_stream_uq").on(t.consumer, t.merchantId, sql`coalesce(${t.outletId}, ${t.merchantId})`),
    foreignKey({ columns: [t.consumer, t.merchantId], foreignColumns: [eventConsumerMerchants.consumer, eventConsumerMerchants.merchantId], name: "event_consumer_cursors_enabled_fk" }).onDelete("cascade"),
  ],
);

/**
 * Events a consumer gave up on: its own (failed every attempt, `behind_id` null) or parked behind an earlier parked event
 * of the same aggregate (`behind_id`). A replay asks for an aggregate's parked events again (`replay_requested_at`); the
 * consumers role delivers them in the order they were parked and marks each `replayed_at`.
 */
export const eventConsumerParked = pgTable(
  "event_consumer_parked",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    consumer: text("consumer").notNull(),
    merchantId: uuid("merchant_id").notNull(),
    outletId: uuid("outlet_id"),
    seq: bigint("seq", { mode: "number" }).notNull(),
    eventId: uuid("event_id").notNull(),
    eventType: text("event_type").notNull(),
    aggregateKind: text("aggregate_kind").notNull(),
    aggregateId: uuid("aggregate_id").notNull(),
    behindId: bigint("behind_id", { mode: "number" }),
    attempts: integer("attempts").notNull(),
    error: text("error").notNull(),
    parkedAt: timestamp("parked_at", { withTimezone: true }).notNull().defaultNow(),
    replayRequestedAt: timestamp("replay_requested_at", { withTimezone: true }),
    replayedAt: timestamp("replayed_at", { withTimezone: true }),
    leaseToken: uuid("lease_token"),
    leasedUntil: timestamp("leased_until", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("event_consumer_parked_event_uq").on(t.consumer, t.eventId),
    index("event_consumer_parked_open_idx").on(t.consumer, t.merchantId, t.aggregateKind, t.aggregateId).where(sql`replayed_at is null`),
    foreignKey({ columns: [t.consumer, t.merchantId], foreignColumns: [eventConsumerMerchants.consumer, eventConsumerMerchants.merchantId], name: "event_consumer_parked_enabled_fk" }).onDelete("cascade"),
  ],
);

export type EventConsumerCursor = typeof eventConsumerCursors.$inferSelect;
export type EventConsumerParked = typeof eventConsumerParked.$inferSelect;
