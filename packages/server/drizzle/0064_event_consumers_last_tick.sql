-- Event consumers: when a consumers process last looked for each enabled consumer's work, so an Admin (event_consumers.list)
-- and an operator can tell that one is running. Nullable, no default: adding it rewrites nothing, and an older API
-- ignores it.
ALTER TABLE "event_consumer_merchants" ADD COLUMN "last_tick_at" timestamp with time zone;
