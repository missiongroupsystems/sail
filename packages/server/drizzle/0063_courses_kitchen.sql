-- Courses on kitchen tickets: each ticket line keeps the course it was sent with and the course's name then, so a
-- rename later never changes a ticket under the cook. Generated columns, with two hand-written parts around them.
-- 1. One table only, kitchen_ticket_lines (every fire inserts into it), so it is also the most contended table of the
-- set. Each ALTER TABLE takes an ACCESS EXCLUSIVE lock held until the set commits; lock_timeout makes a wait give up
-- after 2 seconds instead of queueing every fire behind it, and the set rolls back and can be run again in a quieter
-- minute. SET LOCAL lasts only until the set's transaction ends, so it is pooler-safe.
-- Both columns are nullable with no default, so no row is rewritten.
-- Grants: kitchen_ticket_lines has table-level grants (0035): app_authenticated and the agents' read-only app_agent see
-- the new columns as they see the others; app_relay and app_guest have no grant on the table at all.
SET LOCAL lock_timeout = '2s';--> statement-breakpoint
ALTER TABLE "kitchen_ticket_lines" ADD COLUMN "course_no" integer;--> statement-breakpoint
ALTER TABLE "kitchen_ticket_lines" ADD COLUMN "course_name" text;--> statement-breakpoint
-- 2. A course is 1 to 6 and has its name with it. NOT VALID: new rows are checked and no table is scanned. Every
-- existing row is null, so a later VALIDATE CONSTRAINT is optional.
ALTER TABLE "kitchen_ticket_lines" ADD CONSTRAINT "kitchen_ticket_lines_course_no_range" CHECK ("course_no" BETWEEN 1 AND 6) NOT VALID;--> statement-breakpoint
ALTER TABLE "kitchen_ticket_lines" ADD CONSTRAINT "kitchen_ticket_lines_course_named" CHECK (("course_no" IS NULL) = ("course_name" IS NULL)) NOT VALID;
