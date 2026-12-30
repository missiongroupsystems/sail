import { pgTable, timestamp, uuid } from "drizzle-orm/pg-core";
import { orders } from "./orders.js";
import { outlets, merchants, stations } from "./org.js";
import { checks } from "./payments.js";
import { tenderTypes } from "./catalogue.js";

/**
 * What a POS station has open, for the customer displays that show it: one row per POS station, replaced as the cashier
 * moves between orders. It is the state of a screen, not a record of the sale, so it is no event and keeps no history; a
 * trigger tells the displays when it changes. A POS station that no customer display shows has no row.
 */
export const customerScreens = pgTable("customer_screens", {
  /** The POS station. */
  stationId: uuid("station_id")
    .primaryKey()
    .references(() => stations.id, { onDelete: "cascade" }),
  merchantId: uuid("merchant_id")
    .notNull()
    .references(() => merchants.id, { onDelete: "cascade" }),
  outletId: uuid("outlet_id")
    .notNull()
    .references(() => outlets.id, { onDelete: "cascade" }),
  /** The order on the POS. Null: none is open there. */
  orderId: uuid("order_id").references(() => orders.id, { onDelete: "set null" }),
  /** The bill being paid, while the POS is on Pay. */
  checkId: uuid("check_id").references(() => checks.id, { onDelete: "set null" }),
  /** The payment method chosen on Pay. */
  tenderTypeId: uuid("tender_type_id").references(() => tenderTypes.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
