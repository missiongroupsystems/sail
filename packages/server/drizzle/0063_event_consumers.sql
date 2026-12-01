-- Event consumers: where each extension consumer is in each stream, which merchants enabled it, and the events it parked.
-- Generated tables, with hand-written parts:
-- 1. lock_timeout first (SET LOCAL lasts until the set's transaction ends, so it is pooler-safe). The events index goes
--    first, before this migration takes any other lock. That is all it can promise: the runner applies every pending
--    migration in one transaction, so when earlier ones are pending too, their locks are already held while it builds.
--    Building it takes a SHARE lock on events, which holds back every event append until the whole set commits, so a
--    wait for that lock gives up after 2 seconds instead of queueing requests behind it. On a large events table, build
--    it beforehand with CREATE UNIQUE INDEX CONCURRENTLY under the same name (IF NOT EXISTS then skips it;
--    docs/self-hosting.md, "Indexes on large tables"). The new tables come after; their foreign keys take
--    short locks on merchants and outlets. Nothing is added to the events write path but this index on merchant-level
--    rows: no column, trigger or query.
-- 2. events_merchant_level_seq_uq: the consumers role reads the merchant-level stream by (merchant_id, seq) where
--    outlet_id is null; events_merchant_seq_idx would walk every outlet's events too. It is unique because appendEvent has
--    been the only writer of events since the first migration and has always numbered merchant-level events from the
--    merchant's merchant_sequences row, locked until commit, so no merchant can already have two at one seq (checked:
--    no other INSERT INTO events in the server, the migrations or the scripts, and the counter row is never reset). If a
--    hand-edited database does have duplicates, this migration fails and names the index, and nothing is applied.
-- 3. Row-level security with the tenant policy on all three tables. Staff (app_authenticated) reach them only through
--    the Admin operations: the enable rows in full (enable, pause, resume, disable), cursors read and inserted (enable
--    writes each existing stream's cursor; disable removes them by the cascade), parked events read, and only
--    replay_requested_at written (replay). Moving a cursor or parking an event is the consumers role's alone, as the
--    connection owner. Agents (app_agent) get no grant: the operations are Admin-only and not on MCP.
SET LOCAL lock_timeout = '2s';--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "events_merchant_level_seq_uq" ON "events" USING btree ("merchant_id","seq") WHERE outlet_id is null;--> statement-breakpoint
CREATE TABLE "event_consumer_cursors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"consumer" text NOT NULL,
	"merchant_id" uuid NOT NULL,
	"outlet_id" uuid,
	"last_seq" bigint NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error" text,
	"lease_token" uuid,
	"leased_until" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "event_consumer_merchants" (
	"consumer" text NOT NULL,
	"merchant_id" uuid NOT NULL,
	"enabled_at" timestamp with time zone DEFAULT now() NOT NULL,
	"paused" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "event_consumer_merchants_consumer_merchant_id_pk" PRIMARY KEY("consumer","merchant_id")
);
--> statement-breakpoint
CREATE TABLE "event_consumer_parked" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"consumer" text NOT NULL,
	"merchant_id" uuid NOT NULL,
	"outlet_id" uuid,
	"seq" bigint NOT NULL,
	"event_id" uuid NOT NULL,
	"event_type" text NOT NULL,
	"aggregate_kind" text NOT NULL,
	"aggregate_id" uuid NOT NULL,
	"behind_id" bigint,
	"attempts" integer NOT NULL,
	"error" text NOT NULL,
	"parked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"replay_requested_at" timestamp with time zone,
	"replayed_at" timestamp with time zone,
	"lease_token" uuid,
	"leased_until" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "event_consumer_cursors" ADD CONSTRAINT "event_consumer_cursors_enabled_fk" FOREIGN KEY ("consumer","merchant_id") REFERENCES "public"."event_consumer_merchants"("consumer","merchant_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_consumer_merchants" ADD CONSTRAINT "event_consumer_merchants_merchant_id_merchants_id_fk" FOREIGN KEY ("merchant_id") REFERENCES "public"."merchants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_consumer_parked" ADD CONSTRAINT "event_consumer_parked_enabled_fk" FOREIGN KEY ("consumer","merchant_id") REFERENCES "public"."event_consumer_merchants"("consumer","merchant_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "event_consumer_cursors_stream_uq" ON "event_consumer_cursors" USING btree ("consumer","merchant_id",coalesce("outlet_id", "merchant_id"));--> statement-breakpoint
CREATE UNIQUE INDEX "event_consumer_parked_event_uq" ON "event_consumer_parked" USING btree ("consumer","event_id");--> statement-breakpoint
CREATE INDEX "event_consumer_parked_open_idx" ON "event_consumer_parked" USING btree ("consumer","merchant_id","aggregate_kind","aggregate_id") WHERE replayed_at is null;
--> statement-breakpoint
-- A cursor or parked event of an outlet belongs to that outlet's merchant (as migration 0051 does for Sail's references).
ALTER TABLE "event_consumer_cursors" ADD CONSTRAINT "event_consumer_cursors_outlet_same_merchant" FOREIGN KEY ("outlet_id","merchant_id") REFERENCES "public"."outlets"("id","merchant_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "event_consumer_parked" ADD CONSTRAINT "event_consumer_parked_outlet_same_merchant" FOREIGN KEY ("outlet_id","merchant_id") REFERENCES "public"."outlets"("id","merchant_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "event_consumer_parked" ADD CONSTRAINT "event_consumer_parked_attempts" CHECK ("attempts" >= 0);--> statement-breakpoint
ALTER TABLE "event_consumer_merchants" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY event_consumer_merchants_tenant ON "event_consumer_merchants" FOR ALL TO app_authenticated USING (merchant_id = sail.merchant_id()) WITH CHECK (merchant_id = sail.merchant_id());--> statement-breakpoint
ALTER TABLE "event_consumer_cursors" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY event_consumer_cursors_tenant ON "event_consumer_cursors" FOR ALL TO app_authenticated USING (merchant_id = sail.merchant_id() AND sail.outlet_allowed(outlet_id)) WITH CHECK (merchant_id = sail.merchant_id() AND sail.outlet_allowed(outlet_id));--> statement-breakpoint
REVOKE UPDATE, DELETE ON "event_consumer_cursors" FROM app_authenticated;--> statement-breakpoint
ALTER TABLE "event_consumer_parked" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY event_consumer_parked_tenant ON "event_consumer_parked" FOR ALL TO app_authenticated USING (merchant_id = sail.merchant_id() AND sail.outlet_allowed(outlet_id)) WITH CHECK (merchant_id = sail.merchant_id() AND sail.outlet_allowed(outlet_id));--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON "event_consumer_parked" FROM app_authenticated;--> statement-breakpoint
GRANT UPDATE ("replay_requested_at") ON "event_consumer_parked" TO app_authenticated;
