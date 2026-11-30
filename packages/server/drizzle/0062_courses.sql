-- Courses, data only: one migration for the register and the kitchen. Generated columns, with two hand-written parts.
-- 1. Each ALTER TABLE takes an ACCESS EXCLUSIVE lock on its table, held until the whole set commits. So the tables go
-- busiest first, and merchant_settings, which almost every request reads, goes last: order_lines (every line write),
-- kitchen_ticket_lines (every fire), products, menu_sections, then merchant_settings. While the set waits for a busy
-- table it holds only the tables before it, never merchant_settings, and every request that reads the settings carries
-- on. lock_timeout makes a wait give up after 2 seconds instead of queueing every request behind it; the set then
-- rolls back and can be run again in a quieter minute. SET LOCAL lasts only until the set's transaction ends, so it is
-- pooler-safe. No column has a volatile default, so no table is rewritten.
-- 2. Course numbers are 1 to 6, a ticket line's course has its name with it, and a merchant has at most 6 course names.
-- NOT VALID: new and changed rows are checked and no table is scanned. Every existing row is null (or empty), so a
-- later VALIDATE CONSTRAINT is optional.
-- Grants: kitchen_ticket_lines has table-level grants (0035): app_authenticated and the agents' read-only app_agent see
-- the new columns as they see the others; app_relay and app_guest have no grant on the table at all.
SET LOCAL lock_timeout = '2s';--> statement-breakpoint
ALTER TABLE "order_lines" ADD COLUMN "course_no" integer;--> statement-breakpoint
ALTER TABLE "order_lines" ADD CONSTRAINT "order_lines_course_no_range" CHECK ("course_no" BETWEEN 1 AND 6) NOT VALID;--> statement-breakpoint
ALTER TABLE "kitchen_ticket_lines" ADD COLUMN "course_no" integer;--> statement-breakpoint
ALTER TABLE "kitchen_ticket_lines" ADD COLUMN "course_name" text;--> statement-breakpoint
ALTER TABLE "kitchen_ticket_lines" ADD CONSTRAINT "kitchen_ticket_lines_course_no_range" CHECK ("course_no" BETWEEN 1 AND 6) NOT VALID;--> statement-breakpoint
ALTER TABLE "kitchen_ticket_lines" ADD CONSTRAINT "kitchen_ticket_lines_course_named" CHECK (("course_no" IS NULL) = ("course_name" IS NULL)) NOT VALID;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "default_course_no" integer;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_default_course_no_range" CHECK ("default_course_no" BETWEEN 1 AND 6) NOT VALID;--> statement-breakpoint
ALTER TABLE "menu_sections" ADD COLUMN "default_course_no" integer;--> statement-breakpoint
ALTER TABLE "menu_sections" ADD CONSTRAINT "menu_sections_default_course_no_range" CHECK ("default_course_no" BETWEEN 1 AND 6) NOT VALID;--> statement-breakpoint
ALTER TABLE "merchant_settings" ADD COLUMN "course_names" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "merchant_settings" ADD CONSTRAINT "merchant_settings_course_names_max" CHECK (cardinality("course_names") <= 6) NOT VALID;
