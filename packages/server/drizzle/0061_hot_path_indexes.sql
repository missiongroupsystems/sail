-- Partial indexes for the print-expiry worker, the back office's expired tickets and the kitchen display's Done list.
-- IF NOT EXISTS so an operator with a large print_jobs or kitchen_tickets table can build them first without blocking
-- writes (CREATE INDEX CONCURRENTLY cannot run inside the migration's transaction); see docs/self-hosting.md, "Indexes on
-- large tables".
CREATE INDEX IF NOT EXISTS "print_jobs_queued_created_idx" ON "print_jobs" USING btree ("created_at") WHERE status = 'queued';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "print_jobs_reprint_of_idx" ON "print_jobs" USING btree ("reprint_of") WHERE reprint_of is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "kitchen_tickets_outlet_bumped_idx" ON "kitchen_tickets" USING btree ("outlet_id","bumped_at") WHERE bumped_at is not null;
