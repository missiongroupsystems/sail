-- Whether a layout's POS buttons show product photos. Additive: every existing layout gets false, so no station changes
-- until someone turns photos on. A constant default on a new column is a catalogue-only change (no table rewrite);
-- lock_timeout makes a wait for the table's lock give up after 2 seconds, and SET LOCAL lasts only until the set's
-- transaction ends. pos_layouts keeps its grants and tenant policy, so the new column is seen, and kept to the tenant,
-- as the others are.
SET LOCAL lock_timeout = '2s';--> statement-breakpoint
ALTER TABLE "pos_layouts" ADD COLUMN "show_photos" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
-- A product photo's small copy for the POS buttons, on the photo's own row: all null for a photo saved without one.
-- Nullable columns with no default are catalogue-only too. The checks mirror the main photo's: all six set or none,
-- JPEG or WebP, at most 60 KB (61440 bytes) and 320 pixels a side. The row keeps its tenant policy; the guest and agent
-- roles, which read a photo's address but never its bytes (0072), are granted the copy's address and size the same way.
ALTER TABLE "product_images" ADD COLUMN "small_content_type" text;--> statement-breakpoint
ALTER TABLE "product_images" ADD COLUMN "small_hash" text;--> statement-breakpoint
ALTER TABLE "product_images" ADD COLUMN "small_width" integer;--> statement-breakpoint
ALTER TABLE "product_images" ADD COLUMN "small_height" integer;--> statement-breakpoint
ALTER TABLE "product_images" ADD COLUMN "small_byte_size" integer;--> statement-breakpoint
ALTER TABLE "product_images" ADD COLUMN "small_bytes" "bytea";--> statement-breakpoint
GRANT SELECT ("small_content_type", "small_hash", "small_width", "small_height", "small_byte_size") ON "product_images" TO app_guest, app_agent;--> statement-breakpoint
ALTER TABLE "product_images" ADD CONSTRAINT "product_images_small" CHECK (num_nulls("small_content_type", "small_hash", "small_width", "small_height", "small_byte_size", "small_bytes") IN (0, 6) AND ("small_content_type" IS NULL OR ("small_content_type" IN ('image/jpeg', 'image/webp') AND "small_byte_size" BETWEEN 1 AND 61440 AND octet_length("small_bytes") = "small_byte_size" AND "small_width" BETWEEN 1 AND 320 AND "small_height" BETWEEN 1 AND 320)));
