import { sql, type SQL } from "drizzle-orm";
import { db } from "../db/client.js";
import { orders } from "../db/schema/index.js";
import { OPEN_STATUSES } from "./open-orders.js";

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

export type OrderCounts = { orders: number; open: number; completed: number; covers: number };

/**
 * Counts over every order `where` matches, never over a list a limit has cut. `open` is every order still open, an empty
 * one too, as the floor's `open_orders` counts it; `completed` and `covers` are the completed orders that are checks, as
 * the Z-report's `orders.count` and `orders.covers` and the sales summary count them.
 */
export async function countOrders(where: SQL): Promise<OrderCounts> {
  const completed = sql`${orders.status} = 'completed' and ${hasBillSql(sql.raw('"orders"."id"'))}`;
  const [n] = await db()
    .select({
      orders: sql<number>`count(*)::int`,
      open: sql<number>`(count(*) filter (where ${orders.status} in (${sql.join(OPEN_STATUSES.map((s) => sql`${s}`), sql`, `)})))::int`,
      completed: sql<number>`(count(*) filter (where ${completed}))::int`,
      covers: sql<number>`coalesce(sum(${orders.pax}) filter (where ${completed}), 0)::int`,
    })
    .from(orders)
    .where(where);
  return n!;
}
