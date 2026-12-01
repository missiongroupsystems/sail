-- Event consumers: when a consumers process last looked for each enabled consumer's work, so an Admin (event_consumers.list)
-- and an operator can tell that one is running. Nullable, no default: adding it rewrites nothing, and an older API
-- ignores it.
-- Only the consumers role (the connection owner) writes it. Staff keep UPDATE on the two columns pause and resume set,
-- and nothing else: a column grant does not narrow a table grant, so the table grant from migration 0001 is taken back
-- first. SELECT ... FOR UPDATE (pause, resume and disable lock the row) needs UPDATE on one column, which this keeps.
ALTER TABLE "event_consumer_merchants" ADD COLUMN "last_tick_at" timestamp with time zone;--> statement-breakpoint
REVOKE UPDATE ON "event_consumer_merchants" FROM app_authenticated;--> statement-breakpoint
GRANT UPDATE ("paused", "updated_at") ON "event_consumer_merchants" TO app_authenticated;
