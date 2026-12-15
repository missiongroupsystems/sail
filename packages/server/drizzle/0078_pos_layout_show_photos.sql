-- Whether a layout's POS buttons show product photos. Additive: every existing layout gets false, so no station changes
-- until someone turns photos on. A constant default on a new column is a catalogue-only change (no table rewrite);
-- lock_timeout makes a wait for the table's lock give up after 2 seconds, and SET LOCAL lasts only until the set's
-- transaction ends. pos_layouts keeps its grants and tenant policy, so the new column is seen, and kept to the tenant,
-- as the others are.
SET LOCAL lock_timeout = '2s';--> statement-breakpoint
ALTER TABLE "pos_layouts" ADD COLUMN "show_photos" boolean DEFAULT false NOT NULL;
