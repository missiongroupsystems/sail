-- A brand's background colour for the guest app's page, as #rrggbb (the API checks it, as it does the accent). Null,
-- as every existing brand gets, keeps the default white. A nullable column without a default is a catalogue-only change
-- (no table rewrite); lock_timeout makes a wait for the table's lock give up after 2 seconds, and SET LOCAL lasts only
-- until the set's transaction ends. Numbered 0075: 0074 is taken by another change. brands has table-level grants and a
-- tenant policy, so the new column is seen, and kept to the tenant, as the others are.
SET LOCAL lock_timeout = '2s';--> statement-breakpoint
ALTER TABLE "brands" ADD COLUMN "background_color" text;
