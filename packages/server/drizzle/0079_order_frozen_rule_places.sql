-- Each pricing rule's place at an order's first payment, stored with the order when its pricing freezes (the same
-- update as frozen_adjustments, and cleared with it), so a reorder made later never moves a rule on that order.
-- Additive: a nullable column with no default is a catalogue-only change (no table rewrite, no backfill); an order
-- frozen before it keeps null and is read as before. lock_timeout makes a wait for the table's lock give up after 2
-- seconds, and SET LOCAL lasts only until the set's transaction ends. orders keeps its grants and tenant policy.
SET LOCAL lock_timeout = '2s';--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "frozen_rule_places" jsonb;
