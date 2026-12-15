-- The address book: Singapore addresses OneMap has suggested, kept so known addresses are still suggested while OneMap
-- or its sign-in is down (services/addresses.ts). Additive: one new table, nothing else is touched.
-- Generated table, with hand-written parts:
-- 1. Public reference data, the same for every merchant, so no merchant_id (the one table besides merchants without it).
--    No request role may read or write it: row-level security on with no policy, and every grant the default
--    privileges give app_authenticated taken back (app_guest, app_relay and app_agent never get one). Only the server
--    reads and writes it, as the connection owner, outside any request's transaction. rls-replay.test.ts walks tables
--    with a merchant_id, so addresses.test.ts checks this table's lock instead.
-- 2. A postal code is six digits; the primary key (postal code, label) keeps one row per address however often it is
--    searched for.
CREATE TABLE "address_book" (
	"postal_code" text NOT NULL,
	"label" text NOT NULL,
	"block" text,
	"road" text,
	"building" text,
	"lat" double precision,
	"lng" double precision,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "address_book_postal_code_label_pk" PRIMARY KEY("postal_code","label")
);
--> statement-breakpoint
ALTER TABLE "address_book" ADD CONSTRAINT "address_book_postal_code_format" CHECK ("postal_code" ~ '^[0-9]{6}$');--> statement-breakpoint
ALTER TABLE "address_book" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON "address_book" FROM app_authenticated, app_guest, app_relay, app_agent;
