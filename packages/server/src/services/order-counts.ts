import { sql, type SQL } from "drizzle-orm";

/**
 * SQL for "this order is not empty": a line still on the bill, or a payment (recorded or reversed) or refund ever
 * recorded on it. The register's twin of `isEmptyOrder` in @sail/shared, and the rule of `report_orders.is_check`
 * (migration 0076); `order-counts.test.ts` holds the three together.
 */
export function hasBillSql(orderId: SQL | string): SQL {
  return sql`(exists (select 1 from order_lines l where l.order_id = ${orderId} and l.status <> 'voided')
    or exists (select 1 from checks c join payments p on p.check_id = c.id where c.order_id = ${orderId})
    or exists (select 1 from refunds r where r.order_id = ${orderId}))`;
}
