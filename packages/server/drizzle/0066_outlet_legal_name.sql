-- An outlet's registered company name, for an outlet that is a legal company of its own: its tax invoice, receipts and
-- refund receipts print it as the seller instead of the merchant's name. Null keeps the merchant's name, as before.
-- Nullable with no default, so no table is rewritten and existing rows are unchanged. ALTER TABLE takes an ACCESS
-- EXCLUSIVE lock on outlets, which most requests read; lock_timeout makes a wait give up after 2 seconds instead of
-- queueing every request behind it, and the set can be run again in a quieter minute. SET LOCAL lasts only until the
-- set's transaction ends, so it is pooler-safe. Grants: outlets has table-level grants, so every role that reads the
-- table sees the new column as it sees the others.
SET LOCAL lock_timeout = '2s';--> statement-breakpoint
ALTER TABLE "outlets" ADD COLUMN "legal_name" text;
