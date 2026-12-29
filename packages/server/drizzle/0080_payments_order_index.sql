-- Payments by order: shift and station reports find each order's last payment by order_id, and checkout and reopening
-- read an order's payments by it, which had no index (a sequential scan of every payment, for each order in a report).
-- Additive: no data changes. A plain CREATE INDEX blocks writes to payments while it builds; IF NOT EXISTS so an
-- operator with a large payments table can build it first without blocking writes, as in 0065 (docs/self-hosting.md,
-- "Indexes on large tables"). lock_timeout makes a wait for the table's lock give up after 2 seconds, and SET LOCAL
-- lasts only until the set's transaction ends.
SET LOCAL lock_timeout = '2s';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "payments_order_idx" ON "payments" USING btree ("order_id");
