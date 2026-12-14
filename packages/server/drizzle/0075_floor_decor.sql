-- Floor decor: plain shapes (a wall, the bar, a counter, a pillar, a plant) on an area's floor plan, drawn behind the tables.
-- Generated table, with hand-written parts:
-- 1. lock_timeout first. The foreign keys take a SHARE ROW EXCLUSIVE lock on outlets and areas, and the unique index
--    on areas (id, outlet_id) a SHARE lock on areas while it builds (areas is small: one row per room), until the set
--    commits, which holds back writes to them; a wait for either gives up after 2 seconds instead of queueing requests
--    behind it, and the set can be run again in a quieter minute. SET LOCAL lasts only until the set's transaction ends.
--    IF NOT EXISTS, as in migrations 0061 and 0063, so an operator can build that index beforehand under the same name.
-- 2. A rectangle's area is in its own outlet, and its outlet is of its own merchant (as migration 0051 does for every
--    reference), so an id of another outlet or merchant fails as an unknown id does. Its kind is one of five, its place and size
--    are within the API's bounds (x + w and y + h at most 100 cells, w and h at least 1: the POS grows its grid to every
--    shape's far edge, so one stray far away would make every station's floor thousands of cells wide), and its text, when it has one, is short.
-- 3. Row-level security as for tables (migrations 0003 and 0017): staff see and write only the rectangles of their own
--    merchant and the outlets they may see. Agents only read them (0017: no agent writes to configuration tables). The
--    guest role gets no grant: the guest app draws no floor plan.
SET LOCAL lock_timeout = '2s';--> statement-breakpoint
CREATE TABLE "floor_decor" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"merchant_id" uuid NOT NULL,
	"outlet_id" uuid NOT NULL,
	"area_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"label" text,
	"x" integer DEFAULT 0 NOT NULL,
	"y" integer DEFAULT 0 NOT NULL,
	"w" integer DEFAULT 2 NOT NULL,
	"h" integer DEFAULT 1 NOT NULL,
	"archived_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "floor_decor" ADD CONSTRAINT "floor_decor_outlet_id_outlets_id_fk" FOREIGN KEY ("outlet_id") REFERENCES "public"."outlets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "floor_decor" ADD CONSTRAINT "floor_decor_area_id_areas_id_fk" FOREIGN KEY ("area_id") REFERENCES "public"."areas"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "floor_decor_outlet_idx" ON "floor_decor" USING btree ("outlet_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "areas_id_outlet_uq" ON "areas" USING btree ("id","outlet_id");--> statement-breakpoint
ALTER TABLE "floor_decor" ADD CONSTRAINT "floor_decor_area_same_outlet" FOREIGN KEY ("area_id","outlet_id") REFERENCES "public"."areas"("id","outlet_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "floor_decor" ADD CONSTRAINT "floor_decor_outlet_id_same_merchant" FOREIGN KEY ("outlet_id","merchant_id") REFERENCES "public"."outlets"("id","merchant_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "floor_decor" ADD CONSTRAINT "floor_decor_area_id_same_merchant" FOREIGN KEY ("area_id","merchant_id") REFERENCES "public"."areas"("id","merchant_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "floor_decor" ADD CONSTRAINT "floor_decor_kind" CHECK ("kind" IN ('wall', 'bar', 'counter', 'pillar', 'plant'));--> statement-breakpoint
ALTER TABLE "floor_decor" ADD CONSTRAINT "floor_decor_geometry" CHECK ("x" >= 0 AND "y" >= 0 AND "w" >= 1 AND "h" >= 1 AND "x" + "w" <= 100 AND "y" + "h" <= 100);--> statement-breakpoint
ALTER TABLE "floor_decor" ADD CONSTRAINT "floor_decor_label" CHECK ("label" IS NULL OR char_length("label") BETWEEN 1 AND 24);--> statement-breakpoint
ALTER TABLE "floor_decor" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY floor_decor_tenant ON "floor_decor" FOR ALL TO app_authenticated USING (merchant_id = sail.merchant_id() AND sail.outlet_allowed(outlet_id)) WITH CHECK (merchant_id = sail.merchant_id() AND sail.outlet_allowed(outlet_id));--> statement-breakpoint
GRANT SELECT ON "floor_decor" TO app_agent;--> statement-breakpoint
CREATE POLICY floor_decor_agent ON "floor_decor" FOR SELECT TO app_agent USING (merchant_id = sail.merchant_id() AND sail.outlet_allowed(outlet_id));
