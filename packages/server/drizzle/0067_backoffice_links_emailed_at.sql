-- When the mail server took an invitation or reset link that was emailed; null for a link that was only shown (a
-- second link within a minute, mail off, the hourly cap reached, a failed send). The merchant's hourly cap on emailed
-- links counts these. Nullable with no default, so no table is rewritten and existing rows are unchanged; lock_timeout
-- makes a wait for the ACCESS EXCLUSIVE lock give up after 2 seconds, and SET LOCAL lasts only until the set's
-- transaction ends. Grants: backoffice_links has table-level grants, so the new column is seen as the others are.
SET LOCAL lock_timeout = '2s';--> statement-breakpoint
ALTER TABLE "backoffice_links" ADD COLUMN "emailed_at" timestamp with time zone;
