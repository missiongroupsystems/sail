-- Hand-written: report_orders gains `is_check`, whether a completed order counts as a check (and its pax as covers).
-- An order is a check unless it is empty: no line still on the bill (every line removed or voided, sent or not, or none
-- added) and no payment (recorded or reversed) or refund ever recorded on it. The same rule as `countsAsCheck` in
-- @sail/shared and `hasBillSql` in the server; the view still lists only completed orders, so a cancelled one is never in it.
-- Additive: the view is dropped and created again with the same columns in the same order and one more at the end, as
-- migrations 0047 and 0049 did, in one transaction, so a reader sees the old view or the new one. No other view reads
-- report_orders. Nothing is written: every money column is the same expression as before, so no total changes; only the
-- order and cover counts that read `is_check` do. The previous release of the API selects columns by name and keeps working.
-- Each probe is an indexed lookup by order: order_lines_order_idx, checks_order_index_uq then payments_check_idx, refunds_order_idx.
-- lock_timeout first, as in migration 0075: a report reading the view holds back the drop; a wait gives up after 2 seconds
-- instead of queueing requests behind it, and the set can be run again.
SET LOCAL lock_timeout = '2s';--> statement-breakpoint
DROP VIEW report_orders;
--> statement-breakpoint
CREATE VIEW report_orders WITH (security_invoker = true) AS
 SELECT o.merchant_id,
    o.outlet_id,
    o.brand_id,
    o.business_date,
    o.id AS order_id,
    o.order_no,
    o.order_type,
    o.channel AS source,
    o.station_id,
    o.opened_by AS staff_id,
    o.opened_by_name AS staff_name,
    o.pax,
    o.status,
    o.opened_at,
    o.completed_at,
    o.subtotal,
    o.discount_total,
    o.fee_total,
    o.tax_total,
    o.taxes,
    o.total,
    o.tax_mode,
    o.fee_total -
        CASE
            WHEN o.tax_mode = 'inclusive'::text THEN ft.fee_tax
            ELSE 0
        END AS fees_net,
    o.subtotal + o.discount_total -
        CASE
            WHEN o.tax_mode = 'inclusive'::text THEN o.tax_total - ft.fee_tax
            ELSE 0
        END AS net_sales,
    (EXISTS ( SELECT 1
           FROM order_lines l
          WHERE l.order_id = o.id AND l.status <> 'voided'::line_status)) OR (EXISTS ( SELECT 1
           FROM checks c
             JOIN payments p ON p.check_id = c.id
          WHERE c.order_id = o.id)) OR (EXISTS ( SELECT 1
           FROM refunds r
          WHERE r.order_id = o.id)) AS is_check
   FROM orders o
     CROSS JOIN LATERAL ( SELECT COALESCE(sum(a.tax_total), 0::bigint)::bigint AS fee_tax
           FROM order_adjustments a
          WHERE a.order_id = o.id AND a.kind = 'fee'::text) ft
  WHERE o.status = 'completed'::order_status;
--> statement-breakpoint
GRANT SELECT ON report_orders TO app_authenticated, app_agent;
