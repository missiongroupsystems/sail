-- Courses, data only. Generated columns, with two hand-written parts around them.
-- 1. Each ADD COLUMN takes a brief exclusive lock on its table. lock_timeout makes it give up after 5 seconds instead
-- of queueing behind a long request and holding up every writer behind it; the set then rolls back and can be run
-- again in a quieter minute. SET LOCAL lasts only until the set's transaction ends, so it is pooler-safe.
-- No column has a volatile default, so no table is rewritten.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "merchant_settings" ADD COLUMN "course_names" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "menu_sections" ADD COLUMN "default_course_no" integer;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "default_course_no" integer;--> statement-breakpoint
ALTER TABLE "order_lines" ADD COLUMN "course_no" integer;--> statement-breakpoint
-- 2. Course numbers are 1 to 6 and a merchant has at most 6 course names. NOT VALID: new and changed rows are checked
-- and no table is scanned. Every existing row is null (or empty), so a later VALIDATE CONSTRAINT is optional.
ALTER TABLE "order_lines" ADD CONSTRAINT "order_lines_course_no_range" CHECK ("course_no" BETWEEN 1 AND 6) NOT VALID;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_default_course_no_range" CHECK ("default_course_no" BETWEEN 1 AND 6) NOT VALID;--> statement-breakpoint
ALTER TABLE "menu_sections" ADD CONSTRAINT "menu_sections_default_course_no_range" CHECK ("default_course_no" BETWEEN 1 AND 6) NOT VALID;--> statement-breakpoint
ALTER TABLE "merchant_settings" ADD CONSTRAINT "merchant_settings_course_names_max" CHECK (cardinality("course_names") <= 6) NOT VALID;
