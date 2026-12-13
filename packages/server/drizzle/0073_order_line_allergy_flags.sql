-- A guest's allergies flagged on an order line, as codes from the shared list (ALLERGENS in @sail/shared), and the same
-- flags copied onto each kitchen ticket line when the line is sent, as its notes are. A constant default with NOT NULL
-- is a catalogue-only change (no table rewrite); existing lines get an empty list. lock_timeout makes a wait for either
-- table's lock give up after 2 seconds, and SET LOCAL lasts only until the set's transaction ends. Grants and row-level
-- security: order_lines and kitchen_ticket_lines have table-level grants and tenant policies, so the new columns are
-- seen, and kept to the tenant, as the others are.
SET LOCAL lock_timeout = '2s';--> statement-breakpoint
ALTER TABLE "order_lines" ADD COLUMN "allergy_flags" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "kitchen_ticket_lines" ADD COLUMN "allergy_flags" text[] DEFAULT '{}' NOT NULL;
