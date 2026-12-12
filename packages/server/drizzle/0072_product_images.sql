-- A product's photo: one row per product, in a table of its own so that reading products never reads image bytes.
-- Generated table, with hand-written parts:
-- 1. lock_timeout first. The foreign keys take a SHARE ROW EXCLUSIVE lock on products and merchants until the set
--    commits, which holds back product writes; a wait for either gives up after 2 seconds instead of queueing requests
--    behind it, and the set can be run again in a quieter minute. SET LOCAL lasts only until the set's transaction ends.
-- 2. The product must be of the row's own merchant (as migration 0051 does for every reference), and the row says what
--    the register checked: a JPEG or WebP of at most 400 KB whose stored size is its bytes' size.
-- 3. Row-level security with the tenant policy for staff. The guest and agent roles may read every column but the
--    bytes (the compiled menu and products.list name the photo by its address); neither may write. Staff and agents
--    see a photo only when they see the product, so a brand-scoped person (0044) sees none of another brand's. The photo itself is
--    served by products.image, a public read outside the request transaction, which reads one row by product and hash.
SET LOCAL lock_timeout = '2s';--> statement-breakpoint
CREATE TABLE "product_images" (
	"product_id" uuid PRIMARY KEY NOT NULL,
	"merchant_id" uuid NOT NULL,
	"content_type" text NOT NULL,
	"hash" text NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"byte_size" integer NOT NULL,
	"bytes" "bytea" NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "product_images" ADD CONSTRAINT "product_images_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_images" ADD CONSTRAINT "product_images_merchant_id_merchants_id_fk" FOREIGN KEY ("merchant_id") REFERENCES "public"."merchants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "product_images_merchant_idx" ON "product_images" USING btree ("merchant_id");--> statement-breakpoint
ALTER TABLE "product_images" ADD CONSTRAINT "product_images_product_id_same_merchant" FOREIGN KEY ("product_id","merchant_id") REFERENCES "public"."products"("id","merchant_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "product_images" ADD CONSTRAINT "product_images_type" CHECK ("content_type" IN ('image/jpeg', 'image/webp'));--> statement-breakpoint
ALTER TABLE "product_images" ADD CONSTRAINT "product_images_size" CHECK ("byte_size" BETWEEN 1 AND 409600 AND octet_length("bytes") = "byte_size");--> statement-breakpoint
ALTER TABLE "product_images" ADD CONSTRAINT "product_images_dimensions" CHECK ("width" BETWEEN 1 AND 4096 AND "height" BETWEEN 1 AND 4096);--> statement-breakpoint
ALTER TABLE "product_images" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY product_images_tenant ON "product_images" FOR ALL TO app_authenticated USING (merchant_id = sail.merchant_id() AND EXISTS (SELECT 1 FROM products p WHERE p.id = product_id)) WITH CHECK (merchant_id = sail.merchant_id() AND EXISTS (SELECT 1 FROM products p WHERE p.id = product_id));--> statement-breakpoint
GRANT SELECT ("product_id", "merchant_id", "content_type", "hash", "width", "height", "byte_size", "updated_at") ON "product_images" TO app_guest, app_agent;--> statement-breakpoint
CREATE POLICY product_images_guest ON "product_images" FOR SELECT TO app_guest USING (merchant_id = sail.merchant_id());--> statement-breakpoint
CREATE POLICY product_images_agent ON "product_images" FOR SELECT TO app_agent USING (merchant_id = sail.merchant_id() AND EXISTS (SELECT 1 FROM products p WHERE p.id = product_id));
