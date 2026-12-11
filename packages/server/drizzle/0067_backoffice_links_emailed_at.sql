-- When an invitation or reset link was claimed to be emailed (cleared again if the send failed); null for a link that
-- was only shown (a second link within a minute, mail off, the hourly cap reached). The merchant's hourly cap on emailed
-- links counts these, by the partial index below. Nullable with no default, so no table is rewritten and existing rows
-- are unchanged; the index is built with a plain CREATE INDEX IF NOT EXISTS in the set's transaction (backoffice_links
-- is small: a few links per staff member), as in 0065. lock_timeout makes a wait for the table's lock give up after 2
-- seconds, and SET LOCAL lasts only until the set's transaction ends. Grants: backoffice_links has table-level grants,
-- so the new column is seen as the others are.
SET LOCAL lock_timeout = '2s';--> statement-breakpoint
ALTER TABLE "backoffice_links" ADD COLUMN "emailed_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "backoffice_links_merchant_emailed_idx" ON "backoffice_links" USING btree ("merchant_id","emailed_at") WHERE emailed_at is not null;
