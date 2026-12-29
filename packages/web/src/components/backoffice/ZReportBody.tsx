"use client";

import { BusinessDay, Money, Panel, reconciliationRows, refundBlocks, showsCardNet, taxRows, tenderRows, useLocale, ValueRows, type ReportRow } from "@sail/ui";
import { cashDifferenceParts } from "@/lib/format";
import { useSession } from "@/lib/session-context";
import { label, ORDER_TYPE_LABEL, REPORT_CLASS_LABEL } from "./labels";
import { plural, type ZReport } from "./register";

type Tender = ZReport["tenders"][number];

/** A report block's rows as label/value rows; the amounts are the register's. */
export function blockRows(rows: ReportRow[]) {
  return rows.map((r) => ({ key: r.key, label: r.label, value: <Money cents={r.amount} signed={r.signed} />, strong: r.strong, indent: r.indent }));
}

/**
 * A cash difference (counted less expected) that says its own sign: "$5.00 short" or "$5.00 over"; zero stays "$0.00".
 * Green at zero, the alert colour otherwise. Used by the end of day report and Shifts. The outer element carries the signed
 * difference as `data-cents`, so a CSV export (report-csv's cellText stops there) writes "-5.00", a number a spreadsheet
 * can add, while the screen reads "$5.00 short".
 */
export function CashDifference({ cents }: { cents: number }) {
  const { cents: amount, word } = cashDifferenceParts(cents);
  if (!word) return <Money cents={cents} signed className="text-status-paid" />;
  return (
    <span className="whitespace-nowrap text-status-alert" data-cents={cents}>
      <Money cents={amount} /> {word}
    </span>
  );
}

/**
 * The end of day report as the register computed it (services/shifts.ts): figures first,
 * then sales, tenders, cash, adjustments, voids and refunds, each in a panel of label/value rows.
 * Used by the end of day report page and the stored summary on a closed shift. Nothing here is computed.
 */
export function ZReportBody({ report, stationName }: { report: ZReport; stationName?: (id: string | null) => string }) {
  const { stamp } = useLocale();
  const r = report;
  const taxMode = useSession().merchant.settings.tax_mode;
  // A merchant without tips sees no tips row, unless a tip was taken anyway (F notes).
  const tipsShown = Boolean(useSession().merchant.settings.tips_enabled);
  const tax = taxRows(r.sales.taxes, taxMode);
  // A shift's count is of orders it took a payment on that were not finished when it closed, not of every open order.
  // One stored before shifts had their own sales counted every open order, and has voids: it keeps "Still open".
  const openLabel = r.scope.shift_id && r.voids === null ? "Left open after a payment" : "Still open";
  const types = Object.entries(r.orders.by_type);
  const blocks = refundBlocks(r.sales, r.refunds, taxMode, r.tax_due);
  const reconciliation = reconciliationRows(r.reconciliation);
  const salesAside = types.length ? types.map(([t, n]) => `${label(ORDER_TYPE_LABEL, t)} ${n}`).join(" · ") : undefined;
  const sales = blocks ? (
    <>
      <Panel title="Sales" aside={salesAside}>
        <ValueRows rows={blockRows(blocks.before)} />
        <ValueRows
          className="mt-1.5 border-t border-rule-subtle pt-1.5"
          rows={[
            { label: "Orders completed", value: r.orders.count },
            ...(r.orders.open_count ? [{ label: openLabel, value: r.orders.open_count }] : []),
            { label: "Guests", value: r.orders.covers },
          ]}
        />
      </Panel>
      <Panel title="Refunds" aside={r.refunds.count ? plural(r.refunds.count, "refund") : undefined}>
        <ValueRows rows={blockRows(blocks.refunds)} />
        {blocks.tipsBack ? <ValueRows className="mt-1.5 border-t border-rule-subtle pt-1.5" rows={blockRows([blocks.tipsBack])} /> : null}
      </Panel>
      <Panel title="After refunds">
        <ValueRows rows={blockRows(blocks.after)} />
        {blocks.taxDue.length ? <ValueRows className="mt-1.5 border-t border-rule-subtle pt-1.5" rows={blockRows(blocks.taxDue)} /> : null}
      </Panel>
    </>
  ) : (
    <Panel title="Sales" aside={salesAside}>
      <ValueRows
        rows={[
          { label: "Gross sales", value: <Money cents={r.sales.gross} /> },
          { label: "Discounts", value: <Money cents={-r.sales.discounts} /> },
          { label: "Net refunded", value: <Money cents={-r.sales.refunds} /> },
          { label: "Net sales", value: <Money cents={r.sales.net} />, strong: true },
          { label: "Service charge and fees (before tax)", value: <Money cents={r.sales.fees} /> },
          ...tax.before.map((t) => ({ key: t.key, label: t.label, value: <Money cents={t.amount} /> })),
          { label: "Total billed", value: <Money cents={r.sales.total} />, strong: true },
          ...tax.after.map((t) => ({ key: t.key, label: t.label, value: <Money cents={t.amount} /> })),
          { label: "Orders completed", value: r.orders.count },
          ...(r.orders.open_count ? [{ label: openLabel, value: r.orders.open_count }] : []),
          { label: "Guests", value: r.orders.covers },
        ]}
      />
    </Panel>
  );

  // Two columns of panels, sales on the left, payments and the drawer on the right. No tile row:
  // every figure is in a panel once.
  return (
    <div className="flex flex-col gap-6">
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-6">
          {sales}
          <Panel title="Service charge, fees and discounts" body="flush" aside={r.adjustments.length ? `${r.adjustments.length}` : undefined}>
            {r.adjustments.length === 0 ? (
              <p className="px-5 pt-4 pb-1 text-ink-2">No service charge, fees or discounts applied.</p>
            ) : (
              <ul className="flex flex-col divide-y divide-rule-subtle">
                {r.adjustments.map((a) => (
                  <li key={`${a.rule_key}-${a.name}`} className="flex flex-wrap items-baseline justify-between gap-x-4 px-5 py-2.5">
                    <span className="text-ink">
                      {/* The amount's sign says fee or discount. */}
                      {a.name}
                      <span className="text-caption text-ink-2">
                        {" "}
                        · {label(REPORT_CLASS_LABEL, a.report_class)} · {plural(a.count, "order")}
                      </span>
                    </span>
                    <Money cents={a.kind === "discount" ? -Math.abs(a.total) : a.total} />
                  </li>
                ))}
              </ul>
            )}
            {/* A shift's report has no voids: a void is not recorded against a shift. */}
            {r.voids ? (
              <ValueRows
                className={r.adjustments.length ? "border-t border-rule-subtle px-5 py-3" : "px-5 pt-1 pb-3"}
                rows={[
                  { label: "Voided items", value: `${r.voids.quantity} on ${plural(r.voids.count, "line")}` },
                  { label: "Voided value", value: <Money cents={r.voids.value} /> },
                ]}
              />
            ) : null}
          </Panel>
        </div>

        <div className="flex min-w-0 flex-col gap-6">
          <Panel title="Payments" aside={r.tenders.length ? plural(r.tenders.reduce((n, t) => n + t.count, 0), "payment") : undefined}>
            {r.tenders.length === 0 ? (
              <p className="text-ink-2">{r.scope.shift_id ? "No payments in this shift." : "No payments on this day."}</p>
            ) : (
              r.tenders.map((t: Tender, i: number) => <ValueRows key={t.tender_type_id} className={i ? "mt-1.5 border-t border-rule-subtle pt-1.5" : undefined} rows={blockRows(tenderRows(t))} />)
            )}
            {reconciliation ? <ValueRows className="mt-1.5 border-t border-rule-subtle pt-1.5" rows={blockRows(reconciliation)} /> : null}
            {showsCardNet(r.tenders) ? <p className="mt-2 text-caption text-ink-2">Compare each card net with the terminal&rsquo;s end-of-day total.</p> : null}
          </Panel>

          {r.reversals?.count ? (
            <Panel title="Payments reversed" aside={plural(r.reversals.count, "payment")}>
              <ValueRows rows={r.reversals.items.map((x) => ({ key: x.payment_id, label: `${x.order_no} · ${x.tender}${x.reason ? ` · ${x.reason.replace(/^reopened: /, "reopened, ")}` : ""}`, value: <Money cents={x.amount} /> }))} />
              <p className="mt-2 text-caption text-ink-2">Voided or reversed. Not in any total above.</p>
            </Panel>
          ) : null}

          <Panel title="Cash drawer">
            <ValueRows
              rows={[
                { label: "Opening float", value: <Money cents={r.cash.float} /> },
                { label: "Cash payments", value: <Money cents={r.cash.cash_payments} /> },
                { label: "Rounding", value: <Money cents={r.cash.rounding} signed /> },
                ...(tipsShown || r.cash.tips ? [{ label: "Cash tips", value: <Money cents={r.cash.tips} /> }] : []),
                { label: "Cash refunds", value: <Money cents={-r.cash.refunds} /> },
                { label: "Expected in the drawer", value: <Money cents={r.cash.expected} />, strong: true },
                { label: "Counted", value: r.cash.counted === null ? <span className="text-ink-2">Not counted yet</span> : <Money cents={r.cash.counted} /> },
                {
                  label: "Cash difference",
                  value: r.cash.variance === null ? <span className="text-ink-2">After the count</span> : <CashDifference cents={r.cash.variance} />,
                },
              ]}
            />
            {r.cash.open_shifts?.count ? (
              <p data-export="note" className="mt-2 text-caption text-ink-2">
                These figures cover closed shifts only. {r.cash.open_shifts.count === 1 ? "1 shift is" : `${r.cash.open_shifts.count} shifts are`} still open: float <Money cents={r.cash.open_shifts.float} />, expected so far <Money cents={r.cash.open_shifts.expected} />.
              </p>
            ) : null}
          </Panel>
        </div>
      </div>

      {/* On screen the filters above say all this; on paper it is the report's footer. */}
      <p className="hidden text-caption text-ink-2 tabular print:block">
        Business day <BusinessDay value={r.scope.business_date} />
        {r.scope.station_id ? ` · ${stationName ? stationName(r.scope.station_id) : "one station"}` : r.scope.shift_id ? "" : " · all stations"} · generated {stamp(r.generated_at)}
      </p>
    </div>
  );
}
