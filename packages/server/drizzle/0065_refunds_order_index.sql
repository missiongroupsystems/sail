-- Refunds by order: the order record an event consumer reads, the order's refunds list and the reopen and refund checks
-- read refunds by order_id, which had no index (a sequential scan of every refund). IF NOT EXISTS so an operator with a
-- large refunds table can build it first without blocking writes; see docs/self-hosting.md, "Indexes on large tables".
CREATE INDEX IF NOT EXISTS "refunds_order_idx" ON "refunds" USING btree ("order_id");
