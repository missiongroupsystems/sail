import { sql } from "drizzle-orm";
import { bigint, date, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { AuditAction } from "@sail/shared";
import { merchants, outlets } from "./org.js";

/**
 * The append-only event log. Outlet events
 * get a per-outlet sequence; merchant-level (configuration) events get a
 * per-merchant sequence and a null outlet_id.
 */
export const events = pgTable(
  "events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    merchantId: uuid("merchant_id")
      .notNull()
      .references(() => merchants.id, { onDelete: "cascade" }),
    outletId: uuid("outlet_id").references(() => outlets.id, { onDelete: "cascade" }),
    seq: bigint("seq", { mode: "number" }).notNull(),
    businessDate: date("business_date").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
    type: text("type").notNull(),
    aggregateKind: text("aggregate_kind").notNull(),
    aggregateId: uuid("aggregate_id").notNull(),
    aggregateVersion: integer("aggregate_version").notNull().default(0),
    operationId: text("operation_id").notNull(),
    idempotencyKey: text("idempotency_key"),
    actor: jsonb("actor").$type<EventActor>().notNull(),
    approval: jsonb("approval").$type<EventApproval | null>(),
    reason: jsonb("reason").$type<{ id?: string; text?: string } | null>(),
    causationId: uuid("causation_id"),
    correlationId: uuid("correlation_id").notNull(),
    payload: jsonb("payload").$type<unknown>().notNull().default({}),
  },
  (t) => [
    uniqueIndex("events_outlet_seq_uq").on(t.outletId, t.seq),
    index("events_merchant_seq_idx").on(t.merchantId, t.seq),
    // The merchant-level stream: `events_outlet_seq_uq` treats every null outlet as distinct, so it neither finds nor
    // constrains these. One merchant-level seq per merchant, as `appendEvent` assigns them.
    uniqueIndex("events_merchant_level_seq_uq").on(t.merchantId, t.seq).where(sql`outlet_id is null`),
    index("events_aggregate_idx").on(t.aggregateKind, t.aggregateId),
    index("events_business_date_idx").on(t.merchantId, t.outletId, t.businessDate),
  ],
);

export type EventActor = {
  principal_type: "staff" | "station" | "guest" | "relay" | "agent" | "system";
  principal_id: string;
  role: string | null;
  name?: string;
  on_behalf_of?: string;
  station_id?: string;
  agent?: { identity_id: string; session_id: string; task_id?: string; model?: string; playbook_versions?: string[] };
};
export type EventApproval = { override_id?: string; proposal_id?: string; approver_id: string; approver_name?: string };

/** One row per outlet: the counter for its event sequence, locked FOR UPDATE at assignment. */
export const outletSequences = pgTable("outlet_sequences", {
  outletId: uuid("outlet_id")
    .primaryKey()
    .references(() => outlets.id, { onDelete: "cascade" }),
  merchantId: uuid("merchant_id").notNull(),
  nextSeq: bigint("next_seq", { mode: "number" }).notNull().default(1),
  /** Per-outlet order number counter (P-0001, QR-0001...). */
  nextOrderNo: integer("next_order_no").notNull().default(1),
});

export const merchantSequences = pgTable("merchant_sequences", {
  merchantId: uuid("merchant_id")
    .primaryKey()
    .references(() => merchants.id, { onDelete: "cascade" }),
  nextSeq: bigint("next_seq", { mode: "number" }).notNull().default(1),
});

/**
 * Audit log: who did what, on which target, when, and who
 * approved it. Written by one server-side function (`audit.record`).
 */
export const auditLog = pgTable(
  "audit_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    merchantId: uuid("merchant_id")
      .notNull()
      .references(() => merchants.id, { onDelete: "cascade" }),
    outletId: uuid("outlet_id"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
    actorType: text("actor_type").notNull(),
    actorId: text("actor_id").notNull(),
    actorName: text("actor_name"),
    actorRole: text("actor_role"),
    onBehalfOf: text("on_behalf_of"),
    // Typed with the shared action list, so a direct insert with an action the list does not name fails to compile.
    action: text("action").$type<AuditAction>().notNull(),
    targetKind: text("target_kind").notNull(),
    targetId: text("target_id"),
    approverId: text("approver_id"),
    approverName: text("approver_name"),
    overrideId: uuid("override_id"),
    reason: text("reason"),
    details: jsonb("details").$type<Record<string, unknown>>().notNull().default({}),
  },
  (t) => [index("audit_merchant_time_idx").on(t.merchantId, t.occurredAt), index("audit_target_idx").on(t.targetKind, t.targetId)],
);

/** Idempotency-Key storage: one row per (principal, key). Replays the stored response. */
export const idempotencyKeys = pgTable(
  "idempotency_keys",
  {
    merchantId: uuid("merchant_id"),
    principalId: text("principal_id").notNull(),
    key: text("key").notNull(),
    requestHash: text("request_hash").notNull(),
    status: integer("status"),
    body: jsonb("body").$type<unknown>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.principalId, t.key] }), index("idempotency_created_idx").on(t.createdAt)],
);

/**
 * Wrong-PIN counter per station (or per staff member when an approval is asked
 * for off a station). Sign-in and manager approval share it. It lives in
 * Postgres so the lockout holds when more than one API machine serves the station.
 */
export const pinAttempts = pgTable(
  "pin_attempts",
  {
    merchantId: uuid("merchant_id").notNull(),
    scope: text("scope").notNull(),
    failures: integer("failures").notNull().default(0),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.merchantId, t.scope] })],
);

/** Recent hits per guest rate-limit key (sliding window), shared by every API machine. */
export const guestRateHits = pgTable(
  "guest_rate_hits",
  {
    merchantId: uuid("merchant_id").notNull(),
    key: text("key").notNull(),
    hits: timestamp("hits", { withTimezone: true, mode: "string" }).array().notNull().default([]),
  },
  (t) => [primaryKey({ columns: [t.merchantId, t.key] })],
);
