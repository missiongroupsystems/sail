import { doublePrecision, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

/**
 * The address book: every Singapore address OneMap has suggested (services/addresses.ts), so known addresses are still
 * suggested while OneMap or its sign-in is down, and a full postal code is answered without asking OneMap. Public
 * reference data, the same for every merchant, so it has no `merchant_id`: no request role can read or write it (row
 * level security with no policy, and no grant; migration 0077). Only the server reads and writes it, as the connection
 * owner. One row per postal code and label, so it grows with the addresses seen, never with the searches.
 */
export const addressBook = pgTable(
  "address_book",
  {
    postalCode: text("postal_code").notNull(),
    label: text("label").notNull(),
    block: text("block"),
    road: text("road"),
    building: text("building"),
    lat: doublePrecision("lat"),
    lng: doublePrecision("lng"),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.postalCode, t.label] })],
);
