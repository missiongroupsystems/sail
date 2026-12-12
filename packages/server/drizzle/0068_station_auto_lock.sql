-- A station's own auto-lock: seconds without a touch before its POS locks, 0 to lock after each order, null to follow
-- the register's idle limit (PIN_SESSION_IDLE_SECONDS) as before. The register's limit stays the ceiling. Nullable with
-- no default, so no table is rewritten and existing rows are unchanged. ALTER TABLE takes an ACCESS EXCLUSIVE lock on
-- stations, which every station request reads; lock_timeout makes a wait give up after 2 seconds, and SET LOCAL lasts
-- only until the set's transaction ends. Grants: stations has table-level grants, so the new column is seen as the
-- others are.
SET LOCAL lock_timeout = '2s';--> statement-breakpoint
ALTER TABLE "stations" ADD COLUMN "auto_lock_seconds" integer;
