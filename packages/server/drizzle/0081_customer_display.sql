-- Customer display: a station of its own kind that shows a POS station's open order to the customer. Additive: a new
-- station kind, four nullable columns on stations (catalogue-only changes) and one new table; no existing station
-- changes. The new kind is not used in this file, since Postgres does not let a transaction use a value it just added.
SET LOCAL lock_timeout = '2s';--> statement-breakpoint
ALTER TYPE "public"."station_kind" ADD VALUE 'customer';--> statement-breakpoint
CREATE TABLE "customer_screens" (
	"station_id" uuid PRIMARY KEY NOT NULL,
	"merchant_id" uuid NOT NULL,
	"outlet_id" uuid NOT NULL,
	"order_id" uuid,
	"check_id" uuid,
	"tender_type_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "stations" ADD COLUMN "shows_station_id" uuid;--> statement-breakpoint
ALTER TABLE "stations" ADD COLUMN "waiting_channel_link_id" uuid;--> statement-breakpoint
ALTER TABLE "stations" ADD COLUMN "payment_tender_type_id" uuid;--> statement-breakpoint
ALTER TABLE "stations" ADD COLUMN "payment_image_url" text;--> statement-breakpoint
ALTER TABLE "customer_screens" ADD CONSTRAINT "customer_screens_station_id_stations_id_fk" FOREIGN KEY ("station_id") REFERENCES "public"."stations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_screens" ADD CONSTRAINT "customer_screens_merchant_id_merchants_id_fk" FOREIGN KEY ("merchant_id") REFERENCES "public"."merchants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_screens" ADD CONSTRAINT "customer_screens_outlet_id_outlets_id_fk" FOREIGN KEY ("outlet_id") REFERENCES "public"."outlets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_screens" ADD CONSTRAINT "customer_screens_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_screens" ADD CONSTRAINT "customer_screens_check_id_checks_id_fk" FOREIGN KEY ("check_id") REFERENCES "public"."checks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_screens" ADD CONSTRAINT "customer_screens_tender_type_id_tender_types_id_fk" FOREIGN KEY ("tender_type_id") REFERENCES "public"."tender_types"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- The rest is hand-written.
-- 1. Every reference stays within the merchant, as 0051 does for the tables before it: the twin of each foreign key on
--    (column, merchant_id), and the stations trigger with the three new references.
ALTER TABLE "customer_screens" ADD CONSTRAINT "customer_screens_station_id_same_merchant" FOREIGN KEY ("station_id", "merchant_id") REFERENCES "stations" ("id", "merchant_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "customer_screens" ADD CONSTRAINT "customer_screens_outlet_id_same_merchant" FOREIGN KEY ("outlet_id", "merchant_id") REFERENCES "outlets" ("id", "merchant_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "customer_screens" ADD CONSTRAINT "customer_screens_order_id_same_merchant" FOREIGN KEY ("order_id", "merchant_id") REFERENCES "orders" ("id", "merchant_id") ON DELETE SET NULL ("order_id");--> statement-breakpoint
ALTER TABLE "customer_screens" ADD CONSTRAINT "customer_screens_check_id_same_merchant" FOREIGN KEY ("check_id", "merchant_id") REFERENCES "checks" ("id", "merchant_id") ON DELETE SET NULL ("check_id");--> statement-breakpoint
ALTER TABLE "customer_screens" ADD CONSTRAINT "customer_screens_tender_type_id_same_merchant" FOREIGN KEY ("tender_type_id", "merchant_id") REFERENCES "tender_types" ("id", "merchant_id") ON DELETE SET NULL ("tender_type_id");--> statement-breakpoint
DROP TRIGGER stations_merchant_refs ON stations;--> statement-breakpoint
CREATE TRIGGER stations_merchant_refs BEFORE INSERT OR UPDATE ON stations FOR EACH ROW EXECUTE FUNCTION sail.check_merchant_refs('layout_id', 'pos_layouts', 'receipt_printer_id', 'printers', 'display_destination_ids', 'display_destinations', 'shows_station_id', 'stations', 'waiting_channel_link_id', 'channel_links', 'payment_tender_type_id', 'tender_types');--> statement-breakpoint
-- 2. The table is the outlet's own. app_authenticated has its grants from the default privileges; no other role gets one.
ALTER TABLE "customer_screens" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY customer_screens_tenant ON "customer_screens" FOR ALL TO app_authenticated USING (merchant_id = sail.merchant_id() AND sail.outlet_allowed(outlet_id)) WITH CHECK (merchant_id = sail.merchant_id() AND sail.outlet_allowed(outlet_id));--> statement-breakpoint
-- 3. What a POS has open is no event, so the change is announced here, when the transaction commits, to the displays
--    that show that station (sse/listener.ts). Saying the same thing again announces nothing.
CREATE FUNCTION sail.notify_customer_screen() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.order_id, NEW.check_id, NEW.tender_type_id) IS NOT DISTINCT FROM (OLD.order_id, OLD.check_id, OLD.tender_type_id) THEN RETURN NULL; END IF;
  PERFORM pg_notify('sail_events', json_build_object(
    'kind', 'customer_screen',
    'merchant_id', NEW.merchant_id,
    'outlet_id', NEW.outlet_id,
    'station_id', NEW.station_id,
    'order_id', NEW.order_id
  )::text);
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE TRIGGER customer_screens_notify AFTER INSERT OR UPDATE ON "customer_screens" FOR EACH ROW EXECUTE FUNCTION sail.notify_customer_screen();
