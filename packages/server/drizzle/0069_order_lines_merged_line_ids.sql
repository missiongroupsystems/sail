-- The requested line_ids that lines.add with `merge` put on a line instead of adding a line of their own. The order
-- snapshot lists them per line, so a till can tell from the line itself whether a tap it sent is already counted. A
-- constant default with NOT NULL is a catalogue-only change (no table rewrite); existing lines get an empty list.
-- lock_timeout makes a wait for order_lines' lock give up after 2 seconds, and SET LOCAL lasts only until the set's
-- transaction ends. Grants: order_lines has table-level grants, so the new column is seen as the others are.
SET LOCAL lock_timeout = '2s';--> statement-breakpoint
ALTER TABLE "order_lines" ADD COLUMN "merged_line_ids" uuid[] DEFAULT '{}' NOT NULL;
