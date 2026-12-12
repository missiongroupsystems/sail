-- An import apply that renames a product runs only when the Admin confirmed the renames (imports.apply confirm_renames).
-- A constant default, so no table is rewritten; existing jobs read false. lock_timeout makes a wait for the ACCESS
-- EXCLUSIVE lock give up after 2 seconds, and SET LOCAL lasts only until the set's transaction ends.
SET LOCAL lock_timeout = '2s';--> statement-breakpoint
ALTER TABLE "import_jobs" ADD COLUMN "confirm_renames" boolean DEFAULT false NOT NULL;
