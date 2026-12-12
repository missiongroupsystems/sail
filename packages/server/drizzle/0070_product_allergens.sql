-- The allergens a product contains, as codes from the shared list (ALLERGENS in @sail/shared). A constant default with
-- NOT NULL is a catalogue-only change (no table rewrite); existing products get an empty list. lock_timeout makes a wait
-- for products' lock give up after 2 seconds, and SET LOCAL lasts only until the set's transaction ends. Grants:
-- products has table-level grants, so the new column is seen as the others are.
SET LOCAL lock_timeout = '2s';--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "allergens" text[] DEFAULT '{}' NOT NULL;
