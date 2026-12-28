"use client";

import { Check, Circle, RotateCcw } from "lucide-react";
import { AllergyPills, BusinessDay, Badge, Button, DescriptionList, Dialog, Group, InlineError, Money, Sheet, SheetSection, Skeleton, taxRows, TextField, useLocale, ValueRows, modifierLabel } from "@sail/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useBusinessDate } from "@/lib/business-date";
import { label, LINE_STATUS_LABEL, ORDER_STATUS_LABEL, ORDER_TYPE_LABEL, CHANNEL_LABEL } from "@/components/backoffice/labels";
import { isWaiting, JobRowActions, JobStatus } from "@/components/backoffice/PrintJobActions";
import { boKeys, can, CHECK_STATUS_LABEL, formatElapsed, openPdf, PRINT_JOB_KIND_LABEL, rolesFor, type CheckSnapshot, type InvoiceIssued, type Refund } from "@/components/backoffice/register";
import { Warnings } from "@/components/backoffice/Warnings";
import { req, type ApiError } from "@/lib/api";
import { api } from "@/lib/api.browser";
import type { OrderSnapshot } from "@/lib/api/types";
import { keys } from "@/lib/query";
import { useSession } from "@/lib/session-context";
import { statusIcon, statusTone, whoFor } from "./OrdersView";
import { RefundSheet, refundableChecks } from "./RefundSheet";
import { useFreshErrors } from "@/lib/fresh-errors";
import { auditActionLabel, balanceParts, eventLabel } from "@/lib/format";
import { lineCourseName } from "@/components/backoffice/courses";
import { useCourseNames } from "@/components/backoffice/use-course-names";

const REFUND_KIND_LABEL: Record<string, string> = { full: "Whole bill", lines: "Some items", amount: "An amount" };

/**
 * How many times the order went to the kitchen (`round_count` counts sends, from the POS or an accepted QR round), said
 * only when it is not the usual once. A QR round that was turned down never went, so an order whose only round was
 * rejected reads "not sent to the kitchen".
 */
function kitchenSends(n: number): string | null {
  return n === 0 ? "not sent to the kitchen" : n === 1 ? null : `sent to the kitchen ${n} times`;
}

/**
 * The order drawer: lines, adjustments, bills, refunds,
 * tickets, events and audit, read-only for Servers. Other roles get the actions
 * their role allows; the register enforces every one of them again.
 */
export function OrderDrawer({ orderId, outletId, tableName, onClose }: { orderId: string | null; outletId: string | null; tableName: (id: string | null) => string; onClose: () => void }) {
  const { dayClock, fullStamp, money, isoDate } = useLocale();
  const { me } = useSession();
  const qc = useQueryClient();
  const readOnly = me.role === "server" || !me.role;
  const canRefund = !readOnly && can(me, "refunds.create");
  const canReopen = !readOnly && can(me, "orders.reopen");
  const canInvoice = !readOnly && can(me, "documents.issue_invoice");
  const canPrint = !readOnly && can(me, "receipts.print");
  const canReprint = !readOnly && can(me, "print_jobs.reprint");
  // The audit trail is a Manager's (audit.list), as the Activity page is: below, the section is left out and never read.
  const canAudit = can(me, "audit.list");

  const [refund, setRefund] = useState<{ checkId: string | null } | null>(null);
  const [reopen, setReopen] = useState(false);
  const [reopenReason, setReopenReason] = useState("");
  // What the last action did, until the order changes again (review 2, N8: an old "already has invoice" stayed up).
  const [note, setNote] = useState<{ text: string; warnings: string[]; version: number | null } | null>(null);
  useEffect(() => setNote(null), [orderId]);

  const order = useQuery({
    queryKey: keys.order(orderId ?? ""),
    queryFn: () => req(api.GET("/v1/orders/{id}", { params: { path: { id: orderId! } } })).then((r) => r.data as unknown as OrderSnapshot),
    enabled: orderId !== null,
  });
  const events = useQuery({
    queryKey: [...keys.outletEvents(outletId ?? ""), orderId],
    queryFn: () => req(api.GET("/v1/outlets/{id}/events", { params: { path: { id: outletId! }, query: { aggregate_id: orderId!, limit: 1000 } } })).then((r) => r.data),
    enabled: orderId !== null && outletId !== null,
  });
  const audit = useQuery({
    // Everything about the order, its lines (a void is audited on the line) and its bills included.
    queryKey: keys.audit({ order_id: orderId ?? undefined }),
    queryFn: () => req(api.GET("/v1/audit", { params: { query: { order_id: orderId!, limit: 100 } } })).then((r) => r.data),
    enabled: orderId !== null && canAudit,
  });
  const refunds = useQuery({
    queryKey: boKeys.orderRefunds(orderId ?? ""),
    queryFn: () => req(api.GET("/v1/orders/{id}/refunds", { params: { path: { id: orderId! } } })).then((r) => r.data as unknown as Refund[]),
    enabled: orderId !== null,
  });
  const jobs = useQuery({
    queryKey: boKeys.orderJobs(orderId ?? ""),
    queryFn: () => req(api.GET("/v1/outlets/{id}/print-jobs", { params: { path: { id: outletId! }, query: { order_id: orderId!, limit: 100 } } })).then((r) => r.data),
    enabled: orderId !== null && outletId !== null,
    refetchInterval: 15_000,
  });
  const printers = useQuery({
    queryKey: boKeys.printers(outletId ?? ""),
    queryFn: () => req(api.GET("/v1/printers", { params: { query: { outlet_id: outletId!, include_archived: "true" } } })).then((r) => r.data),
    enabled: orderId !== null && outletId !== null,
    staleTime: 60_000,
  });

  const o = order.data;
  // Names a voided line's course; read only for an order that carries courses.
  const courseNames = useCourseNames(o?.courses !== undefined);
  // A reprice is the register's bookkeeping between the events a person did; it is left out of the list.
  const shownEvents = useMemo(() => events.data?.filter((e) => e.type !== "order.repriced"), [events.data]);
  const lines = useMemo(() => (o?.lines ?? []).slice().sort((a, b) => (a.seat_no ?? 0) - (b.seat_no ?? 0) || a.sort - b.sort), [o]);
  const checks = useMemo(() => ((o?.checks ?? []) as CheckSnapshot[]).slice().sort((a, b) => a.index - b.index), [o]);
  const refundable = useMemo(() => refundableChecks(checks), [checks]);
  // A cancelled order owes nothing: it shows only the bills money went through (a payment reversed before the
  // cancel, say), none of them as "Unpaid", and a refund control only while something is left to refund. One cancelled
  // before any payment (its only QR round rejected) shows no bill and no Refund.
  const cancelled = o?.status === "cancelled";
  const shownChecks = useMemo(() => (cancelled ? checks.filter((c) => c.payments.length > 0 || c.paid_total !== 0 || c.refunded_total !== 0) : checks), [cancelled, checks]);
  // Reopening is for the register's current business day, not the browser's calendar day.
  const today = useBusinessDate(outletId);
  const sameDay = o ? o.business_date === today : false;

  useEffect(() => {
    if (note?.version != null && o && o.version !== note.version) setNote(null);
  }, [o, note]);

  const settle = async (text: string, warnings: string[] = []) => {
    setNote({ text, warnings, version: null });
    await Promise.all([qc.invalidateQueries({ queryKey: keys.order(orderId ?? "") }), qc.invalidateQueries({ queryKey: ["orders"] }), qc.invalidateQueries({ queryKey: ["print-jobs"] }), qc.invalidateQueries({ queryKey: ["audit"] }), qc.invalidateQueries({ queryKey: keys.outletEvents(outletId ?? "") })]);
    const version = qc.getQueryData<OrderSnapshot>(keys.order(orderId ?? ""))?.version ?? null;
    setNote((n) => (n && n.text === text ? { ...n, version } : n));
  };

  // The register is asked first (a dry run), so a reopen it would refuse (a terminal payment, a refund, a closed day)
  // says why as the dialog opens, with no reason to type (review 2, N3). It is asked once per opening: its key is not
  // under the order's, so reloading the order after the reopen does not send it again (that answered 409, review 4 T2),
  // and neither does the window regaining focus.
  const reopenCheck = useQuery({
    queryKey: ["reopen-check", orderId ?? ""],
    queryFn: async (): Promise<{ message: string; remedy: string | null } | null> => {
      try {
        await req(api.POST("/v1/orders/{id}/reopen", { params: { path: { id: orderId! } }, body: { reason: "dry run", dry_run: true } }));
        return null;
      } catch (e) {
        const err = e as ApiError;
        return err.code === "invariant_violation" || err.code === "state_conflict" ? { message: err.message, remedy: err.remedy ?? null } : null;
      }
    },
    enabled: reopen && orderId !== null,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const reopenRefusal = reopenCheck.data ?? null;
  const doReopen = useMutation<{ warnings: string[] }, ApiError, string>({
    mutationFn: (reason) => req(api.POST("/v1/orders/{id}/reopen", { params: { path: { id: orderId! } }, body: { reason } })),
    onSuccess: async (r) => {
      setReopen(false);
      await settle("Order reopened. Its payments are reversed and the bills are open again.", r.warnings);
    },
  });
  const printReceipt = useMutation<{ warnings: string[] }, ApiError, CheckSnapshot>({
    mutationFn: (c) => req(api.POST("/v1/checks/{id}/receipt/print", { params: { path: { id: c.id } }, body: {} })),
    onSuccess: (r, c) => settle(`Receipt for ${c.label} queued on the receipt printer.`, r.warnings),
  });
  // Create tax invoice issues it and opens its PDF, as the POS does (review 2, N8).
  const issueInvoice = useMutation<{ data: InvoiceIssued; warnings: string[] }, ApiError, CheckSnapshot>({
    mutationFn: async (c) => {
      const r = await req(api.POST("/v1/checks/{id}/invoice", { params: { path: { id: c.id } }, body: {} }));
      await openPdf(`/v1/checks/${c.id}/invoice.pdf`, `${r.data.invoice_no}.pdf`);
      return r as { data: InvoiceIssued; warnings: string[] };
    },
    onSuccess: (r, c) => settle(r.data.reused ? `Invoice ${r.data.invoice_no} for ${c.label}.` : `Invoice ${r.data.invoice_no} issued for ${c.label}.`, r.warnings),
  });
  const invoicePdf = useMutation<void, ApiError, CheckSnapshot>({ mutationFn: (c) => openPdf(`/v1/checks/${c.id}/invoice.pdf`, `${c.invoice_no ?? "invoice"}.pdf`) });
  const cancelledPdf = useMutation<void, ApiError, { id: string; file: string; doc: "invoice" | "credit-note" }>({ mutationFn: ({ id, file, doc }) => openPdf(`/v1/invoice-cancellations/${id}/${doc}.pdf`, `${file}.pdf`) });
  const creditNotePdf = useMutation<void, ApiError, Refund>({ mutationFn: (r) => openPdf(`/v1/refunds/${r.id}/credit-note.pdf`, `${r.credit_note_no ?? "credit-note"}.pdf`) });
  const printRefund = useMutation<{ warnings: string[] }, ApiError, Refund>({
    mutationFn: (r) => req(api.POST("/v1/refunds/{id}/receipt/print", { params: { path: { id: r.id } }, body: {} })),
    onSuccess: (res, r) => settle(`Refund receipt ${r.refund_receipt_no} queued on the receipt printer.`, res.warnings),
  });

  const actionError = doReopen.error ?? printReceipt.error ?? issueInvoice.error ?? invoicePdf.error ?? cancelledPdf.error ?? creditNotePdf.error ?? printRefund.error;

  useFreshErrors(orderId, null, doReopen, printReceipt, issueInvoice, invoicePdf, cancelledPdf, creditNotePdf, printRefund);
  return (
    <Sheet
      isOpen={orderId !== null}
      onOpenChange={(open) => !open && onClose()}
      title={
        o ? (
          <span className="inline-flex flex-wrap items-center gap-2.5">
            {o.order_no}
            <Badge tone={statusTone(o.status)} icon={statusIcon(o.status)}>
              {label(ORDER_STATUS_LABEL, o.status)}
            </Badge>
          </span>
        ) : (
          "Order"
        )
      }
      description={
        o ? (
          <>
            {/* A table says dine-in, and the POS is the usual channel: each is named only when it is not implied. */}
            {[
              o.order_type === "dine_in" && whoFor(o, tableName) !== "—" ? "" : label(ORDER_TYPE_LABEL, o.order_type),
              whoFor(o, tableName) === "—" ? (o.pax ? `${o.pax} ${o.pax === 1 ? "guest" : "guests"}` : "") : `${o.order_type === "dine_in" ? "Table " : ""}${whoFor(o, tableName)}${o.pax ? ` · ${o.pax} ${o.pax === 1 ? "guest" : "guests"}` : ""}`,
              o.channel === "pos" ? "" : label(CHANNEL_LABEL, o.channel),
              o.opened_by.name,
              dayClock(o.opened_at),
            ]
              .filter(Boolean)
              .join(" · ")}
            {/* The second line only for the unusual: a business day that is not the day it opened (after midnight), or a
                kitchen count other than once. */}
            {((parts) =>
              parts.length ? <span className="block text-caption text-ink-3">{parts.map((p, i) => <span key={i}>{i ? " · " : ""}{p}</span>)}</span> : null)(
              [
                o.business_date !== isoDate(new Date(o.opened_at)) ? <>Business day <BusinessDay value={o.business_date} /></> : null,
                kitchenSends(o.round_count),
              ].filter((x) => x !== null),
            )}
          </>
        ) : undefined
      }
    >
      {order.isPending ? <Skeleton lines={8} /> : null}
      <InlineError error={order.error} />
      {o ? (
        <div className="flex flex-col gap-6">
          {o.ready_by || o.delivery_address || o.notes ? (
            <Group>
              <DescriptionList
                layout="grid"
                className="px-4 py-3.5"
                items={[
                  ...(o.ready_by ? [{ term: "Ready by", detail: dayClock(o.ready_by) }] : []),
                  ...(o.delivery_address ? [{ term: "Delivery address", detail: o.delivery_address }] : []),
                  ...(o.notes ? [{ term: "Notes", detail: o.notes }] : []),
                ]}
              />
            </Group>
          ) : null}

          {note ? (
            <div className="flex flex-col gap-2 rounded-[14px] bg-surface-2 px-4 py-3" role="status">
              <p className="text-body text-ink">{note.text}</p>
              <Warnings warnings={note.warnings} />
            </div>
          ) : null}
          <InlineError error={actionError} />
          {readOnly ? <p className="text-caption text-ink-2">View only. A Cashier or above can refund, reopen and print receipts and invoices.</p> : null}

          <SheetSection label="Totals">
            <Group>
              <ValueRows
                className="px-4 py-3"
                rows={[
                  { label: "Subtotal", value: <Money cents={o.totals.subtotal} /> },
                  { label: "Discounts", value: <Money cents={o.totals.discount_total} /> },
                  { label: "Service charge and fees", value: <Money cents={o.totals.fee_total} /> },
                  ...taxRows(o.totals.taxes, o.totals.tax_mode).before.map((t) => ({ label: t.label, value: <Money cents={t.amount} /> })),
                  { label: <span className="font-heading text-[15px] font-semibold">Total</span>, value: <Money cents={o.totals.total} size="heading" />, strong: true },
                  ...taxRows(o.totals.taxes, o.totals.tax_mode).after.map((t) => ({ label: t.label, value: <Money cents={t.amount} /> })),
                  { label: "Paid", value: <Money cents={o.paid_total} /> },
                  ...(o.refunded_total ? [{ label: "Refunded", value: <Money cents={-o.refunded_total} /> }] : []),
                  // A negative balance is money taken beyond the order's total: owed to the guest, with the refund beside it.
                  o.balance < 0
                    ? { label: <span className="font-heading text-[15px] font-semibold">Owed to the guest</span>, value: <Money cents={-o.balance} size="heading" />, strong: true }
                    : { label: <span className="font-heading text-[15px] font-semibold">Still to pay</span>, value: <Money cents={o.balance} size="heading" />, strong: true },
                ]}
              />
            </Group>
            {!readOnly && !(cancelled && refundable.length === 0) ? (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                {/* Refund is on each paid bill below: one button per thing to refund, not a second one for the order. */}
                {o.status === "completed" ? (
                  <Button
                    size="sm"
                    onPress={() => {
                      setReopenReason("");
                      setReopen(true);
                    }}
                    isDisabled={!canReopen || !sameDay}
                  >
                    Reopen order
                  </Button>
                ) : null}
                <span className="text-caption text-ink-2">{!canRefund ? rolesFor("refunds.create") : o.status === "completed" && !canReopen ? rolesFor("orders.reopen") : o.status === "completed" && !sameDay ? "Reopen works on the same business day only. Correct a past day with a refund: it counts on today." : ""}</span>
              </div>
            ) : null}
          </SheetSection>

          <SheetSection label="Bills" aside={<span className="text-caption text-ink-3 tabular">{shownChecks.length}</span>}>
            {shownChecks.length === 0 ? <p className="text-ink-2">{cancelled ? "None: the order was cancelled before anything was paid." : "No bills yet."}</p> : null}
            {shownChecks.map((c) => {
              const paid = c.locked && c.paid_total > 0;
              return (
                <Group key={c.id}>
                  <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-3">
                    <span className="inline-flex flex-wrap items-baseline gap-2">
                      <span className="text-[14.5px] font-medium text-ink">{c.label}</span>
                      {c.seat_no ? <span className="text-caption text-ink-2">Seat {c.seat_no}</span> : null}
                      {c.invoice_no ? <span className="tabular text-caption text-ink-2">Invoice {c.invoice_no}</span> : null}
                    </span>
                    {cancelled && c.status === "open" ? null : (
                      <Badge tone={c.status === "paid" ? "paid" : c.status === "open" ? "neutral" : "bill"} icon={c.status === "paid" ? Check : c.status === "open" ? Circle : RotateCcw}>{label(CHECK_STATUS_LABEL, c.status)}</Badge>
                    )}
                  </div>
                  {c.payments.length ? (
                    <ul className="flex flex-col gap-1 px-4 py-3">
                      {c.payments.map((p) => (
                        <li key={p.id} className={`flex flex-wrap items-baseline justify-between gap-x-4 text-caption ${p.status === "reversed" ? "text-ink-2 line-through" : "text-ink-2"}`}>
                          <span>
                            {p.tender}
                            {p.reference ? ` · ${p.reference}` : ""}
                            {p.recorded_by ? ` · ${p.recorded_by}` : ""} · {dayClock(p.created_at)}
                            {p.status === "reversed" ? " · reversed" : ""}
                          </span>
                          <span className="tabular">
                            <Money cents={p.amount} size="caption" />
                            {p.rounding_cents ? ` (rounding ${money(p.rounding_cents, { signed: true })})` : ""}
                            {p.tip_cents ? ` · tip ` : ""}
                            {p.tip_cents ? <Money cents={p.tip_cents} size="caption" /> : null}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {c.cancelled_invoices?.length ? (
                    // An invoice cancelled when a reopen or void reversed the bill's payment: kept, with its credit note.
                    <ul className="flex flex-col gap-1 px-4 py-2" aria-label="Cancelled invoices">
                      {c.cancelled_invoices.map((x) => (
                        <li key={x.id} className="flex flex-wrap items-center justify-between gap-x-4 text-caption text-ink-2">
                          <span>
                            <span className="tabular">{x.invoice_no}</span> cancelled by <span className="tabular">{x.credit_note_no}</span> · {dayClock(x.cancelled_at)}
                          </span>
                          <span className="inline-flex gap-1">
                            <Button variant="quiet" className="min-h-9 px-2.5 text-caption max-sm:min-h-11" onPress={() => cancelledPdf.mutate({ id: x.id, file: `${x.invoice_no}-cancelled`, doc: "invoice" })} isPending={cancelledPdf.isPending && cancelledPdf.variables?.id === x.id && cancelledPdf.variables.doc === "invoice"}>
                              Invoice PDF
                            </Button>
                            <Button variant="quiet" className="min-h-9 px-2.5 text-caption max-sm:min-h-11" onPress={() => cancelledPdf.mutate({ id: x.id, file: x.credit_note_no, doc: "credit-note" })} isPending={cancelledPdf.isPending && cancelledPdf.variables?.id === x.id && cancelledPdf.variables.doc === "credit-note"}>
                              Credit note PDF
                            </Button>
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {/* A bill nothing was paid on is its total: the Unpaid pill says the rest, so no Paid $0.00 and Still to pay rows. */}
                  <ValueRows
                    className="px-4 py-3"
                    rows={[
                      { label: <span className="font-heading text-[15px] font-semibold">Total</span>, value: <Money cents={c.totals.total} size="heading" />, strong: true },
                      ...(c.paid_total === 0 && !c.refunded_total && c.payments.length === 0 ? [] : [{ label: "Paid", value: <Money cents={c.paid_total} /> }]),
                      // In the order's own order above: Total, Paid, Refunded, Still to pay. Still to pay is the total less
                      // what was paid; a refund does not enter it.
                      ...(c.refunded_total ? [{ label: "Refunded", value: <Money cents={-c.refunded_total} /> }] : []),
                      ...(c.balance && c.balance !== c.totals.total ? [{ label: balanceParts(c.balance).owed ? "Owed to the guest" : "Still to pay", value: <Money cents={balanceParts(c.balance).cents} /> }] : []),
                    ]}
                  />
                  {!readOnly && paid ? (
                    <div className="flex flex-wrap items-center gap-1 px-3 py-2">
                      <Button variant="quiet" className="min-h-9 px-2.5 text-caption max-sm:min-h-11" isDisabled={!canPrint} onPress={() => printReceipt.mutate(c)} isPending={printReceipt.isPending && printReceipt.variables?.id === c.id}>
                        Print receipt
                      </Button>
                      {c.invoice_no ? (
                        <Button variant="quiet" className="min-h-9 px-2.5 text-caption max-sm:min-h-11" onPress={() => invoicePdf.mutate(c)} isPending={invoicePdf.isPending && invoicePdf.variables?.id === c.id}>
                          Tax invoice PDF
                        </Button>
                      ) : (
                        <Button variant="quiet" className="min-h-9 px-2.5 text-caption max-sm:min-h-11" isDisabled={!canInvoice} onPress={() => issueInvoice.mutate(c)} isPending={issueInvoice.isPending && issueInvoice.variables?.id === c.id}>
                          Create tax invoice
                        </Button>
                      )}
                      {refundable.some((r) => r.id === c.id) ? (
                        <Button variant="quiet" className="min-h-9 px-2.5 text-caption max-sm:min-h-11" isDisabled={!canRefund} onPress={() => setRefund({ checkId: c.id })}>
                          Refund…
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                </Group>
              );
            })}
          </SheetSection>

          <SheetSection label="Lines" aside={<span className="text-caption text-ink-3 tabular">{lines.length}</span>}>
            {lines.length ? (
              <Group>
                <ul className="flex flex-col divide-y divide-rule-subtle">
                  {lines.map((l) => {
                    const course = o ? lineCourseName(o, l, courseNames) : null;
                    return (
                    <li key={l.id} className={`flex flex-col gap-0.5 px-4 py-3 ${l.status === "voided" ? "text-ink-2 line-through" : ""}`}>
                      <div className="flex items-baseline gap-3">
                        <span className="w-8 shrink-0 tabular text-ink-2">{l.quantity}×</span>
                        <span className="min-w-0 flex-1 text-[14.5px] text-ink">
                          {l.name}
                          {l.seat_no ? <span className="ml-2 text-caption text-ink-2 no-underline">Seat {l.seat_no}</span> : null}
                          {course ? <span className="ml-2 text-caption text-ink-2 no-underline">{course}</span> : null}
                          {/* Sent is the usual state of a line here: the pill is for one not sent, held or voided. */}
                          {l.status === "fired" ? null : (
                            <Badge className="ml-2" tone={l.status === "voided" ? "alert" : l.status === "held" ? "bill" : "neutral"}>
                              {l.status === "voided" && !l.fired_at ? "Removed" : label(LINE_STATUS_LABEL, l.status)}
                            </Badge>
                          )}
                        </span>
                        <span className="inline-flex flex-col items-end">
                          <Money cents={l.amounts.base} />
                          {l.amounts.discount ? <Money cents={l.amounts.discount} className="text-caption text-ink-2" /> : null}
                        </span>
                      </div>
                      {l.modifiers.length ? <p className="pl-11 text-caption text-ink-2">{l.modifiers.map(modifierLabel).join(", ")}</p> : null}
                      <AllergyPills codes={l.allergy_flags} className="pl-11" />
                      {l.notes ? <p className="pl-11 text-caption text-ink-2">“{l.notes}”</p> : null}
                      {l.void_reason ? <p className="pl-11 text-caption text-status-alert no-underline">{l.fired_at ? "Voided" : "Removed"}: {l.void_reason}</p> : null}
                      {/* The unit price only where the amount is not it already; who sent it and when is in Events. */}
                      {l.quantity > 1 || !l.unit_price ? (
                        <p className="pl-11 text-caption text-ink-2 tabular">
                          {l.unit_price ? <><Money cents={l.unit_amount ?? l.unit_price} size="caption" /> each</> : "open price"}
                        </p>
                      ) : null}
                    </li>
                    );
                  })}
                </ul>
              </Group>
            ) : null}
          </SheetSection>

          <SheetSection label="Discounts and fees" aside={<span className="text-caption text-ink-3 tabular">{o.adjustments.length}</span>}>
            {o.adjustments.length === 0 ? (
              <p className="text-ink-2">No discounts or fees on this order.</p>
            ) : (
              <Group>
                <ul className="flex flex-col divide-y divide-rule-subtle">
                  {o.adjustments.map((a) => (
                    <li key={a.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-4 py-3">
                      <span className="text-ink">{a.name}</span>
                      {/* The sign says fee or discount; the rule's version is the register's, not a fact to act on. */}
                      <span className="text-caption text-ink-2">
                        {[
                          // People by name, from the manual application: the adjustment itself holds their staff ids (live-test C-5).
                          ...((m) => [m?.applied_by ? `by ${m.applied_by}` : "", m?.approved_by ? `approved by ${m.approved_by}` : ""])(o.manual_applications.find((m) => m.id === a.manual_application_id)),
                          a.reason ?? "",
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                      <Money cents={a.total} signed className="ml-auto" />
                    </li>
                  ))}
                </ul>
              </Group>
            )}
          </SheetSection>

          {/* Refunds and Tickets show only when there is one: an empty section said "none" in a full sentence. */}
          <InlineError error={refunds.error} />
          {(refunds.data ?? []).length ? (
          <SheetSection label="Refunds" aside={<span className="text-caption text-ink-3 tabular">{refunds.data!.length}</span>}>
            {(refunds.data ?? []).length ? (
              <Group>
                <ul className="flex flex-col divide-y divide-rule-subtle">
                  {(refunds.data ?? []).map((r) => (
                    <li key={r.id} className="flex flex-col gap-1 px-4 py-3">
                      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                        <span className="inline-flex flex-wrap items-baseline gap-2">
                          <span className="tabular text-ink">{r.refund_receipt_no}</span>
                          {r.credit_note_no ? <span className="tabular text-caption text-ink-2">Credit note {r.credit_note_no}</span> : null}
                          <Badge>{label(REFUND_KIND_LABEL, r.kind)}</Badge>
                        </span>
                        <Money cents={-r.totals.total} />
                      </div>
                      <p className="text-caption text-ink-2">
                        {dayClock(r.created_at)}
                        {r.refunded_by ? ` · ${r.refunded_by}` : ""}
                        {r.approved_by ? ` · approved by ${r.approved_by}` : ""} · {r.reason}
                      </p>
                      {!readOnly ? (
                        <div className="-ml-2.5 flex flex-wrap items-center gap-1">
                          {r.credit_note_no ? (
                            <Button variant="quiet" className="min-h-9 px-2.5 text-caption max-sm:min-h-11" onPress={() => creditNotePdf.mutate(r)} isPending={creditNotePdf.isPending && creditNotePdf.variables?.id === r.id}>
                              Download credit note PDF
                            </Button>
                          ) : null}
                          <Button variant="quiet" className="min-h-9 px-2.5 text-caption max-sm:min-h-11" isDisabled={!canPrint} onPress={() => printRefund.mutate(r)} isPending={printRefund.isPending && printRefund.variables?.id === r.id}>
                            Reprint refund receipt
                          </Button>
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </Group>
            ) : null}
          </SheetSection>
          ) : null}

          {/* A ticket a kitchen display showed is no print job: the Events list says where it went (M3). */}
          <InlineError error={jobs.error} />
          {(jobs.data ?? []).length ? (
          <SheetSection label="Tickets" aside={<span className="text-caption text-ink-3 tabular">{jobs.data!.length}</span>}>
            {(jobs.data ?? []).length ? (
              <Group>
                <ul className="flex flex-col divide-y divide-rule-subtle">
                  {(jobs.data ?? []).map((j) => (
                    <li key={j.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2.5">
                      <span className="inline-flex min-w-0 flex-wrap items-baseline gap-2">
                        <span className="text-ink">{label(PRINT_JOB_KIND_LABEL, j.kind)}</span>
                        <span className="text-caption text-ink-2">
                          {(printers.data ?? []).find((p) => p.id === j.printer_id)?.name ?? "A removed printer"} · {dayClock(j.created_at)}
                          {j.copies > 1 ? ` · copy ${j.copy_no}/${j.copies}` : ""}
                          {isWaiting(j) ? ` · waiting ${formatElapsed(j.age_seconds)}` : ""}
                          {j.last_error ? ` · ${j.last_error}` : ""}
                        </span>
                        <JobStatus job={j} />
                      </span>
                      {canReprint ? <JobRowActions job={j} printers={printers.data ?? []} onDone={(text, warnings) => settle(text, warnings)} compact /> : null}
                    </li>
                  ))}
                </ul>
              </Group>
            ) : null}
          </SheetSection>
          ) : null}

          <SheetSection label="Order history" aside={<span className="text-caption text-ink-3 tabular">{shownEvents ? `${shownEvents.length}` : "loading"}</span>}>
            {events.isPending ? <Skeleton lines={3} /> : null}
            <InlineError error={events.error} />
            {shownEvents && shownEvents.length === 0 ? <p className="text-ink-2">Nothing recorded yet.</p> : null}
            {(shownEvents ?? []).length ? (
              <Group>
                <ol className="flex flex-col divide-y divide-rule-subtle">
                  {(shownEvents ?? []).map((e) => (
                    <li key={e.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-4 py-2.5">
                      <span className="tabular whitespace-nowrap text-ink-2" title={fullStamp(e.occurred_at)}>
                        {dayClock(e.occurred_at)}
                      </span>
                      <span className="text-caption text-ink">{eventLabel(e.type, e.payload)}</span>
                      {/* Who, then why: the dot only between two of them, never before the first. */}
                      <span className="text-caption text-ink-2">
                        {[
                          typeof e.actor === "object" && e.actor && "name" in e.actor && e.actor.name ? String(e.actor.name) : "",
                          e.reason && typeof e.reason === "object" && "text" in e.reason && e.reason.text ? String(e.reason.text) : "",
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </li>
                  ))}
                </ol>
              </Group>
            ) : null}
          </SheetSection>

          {canAudit ? (
            <SheetSection label="Activity" aside={<span className="text-caption text-ink-3 tabular">{audit.data ? `${audit.data.length}` : "loading"}</span>}>
              {audit.isPending ? <Skeleton lines={3} /> : null}
              <InlineError error={audit.error} />
              {audit.data && audit.data.length === 0 ? <p className="text-ink-2">Nothing recorded yet.</p> : null}
              {(audit.data ?? []).length ? (
                <Group>
                  <ol className="flex flex-col divide-y divide-rule-subtle">
                    {(audit.data ?? []).map((a) => (
                      <li key={a.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-4 py-2.5">
                        <span className="tabular whitespace-nowrap text-ink-2" title={fullStamp(a.occurred_at)}>
                          {dayClock(a.occurred_at)}
                        </span>
                        <span className="text-caption text-ink">{auditActionLabel(a.action)}</span>
                        <span className="text-caption text-ink-2">
                          {/* The name alone, as Order history above says it. */}
                          {a.actor_name ?? a.actor_type}
                          {a.approver_name ? ` · approved by ${a.approver_name}` : ""}
                          {a.reason ? ` · ${a.reason}` : ""}
                        </span>
                      </li>
                    ))}
                  </ol>
                </Group>
              ) : null}
            </SheetSection>
          ) : null}
        </div>
      ) : null}
      {o ? <RefundSheet order={o} checks={checks} initialCheckId={refund?.checkId ?? null} isOpen={refund !== null} onClose={() => setRefund(null)} /> : null}

      <Dialog
        isOpen={reopen}
        onOpenChange={(open) => !open && setReopen(false)}
        title={o ? `Reopen ${o.order_no}` : "Reopen order"}
        footer={
          reopenRefusal ? (
            <Button variant="primary" onPress={() => setReopen(false)}>
              Close
            </Button>
          ) : (
            <>
              <Button variant="quiet" onPress={() => setReopen(false)} isDisabled={doReopen.isPending}>
                Cancel
              </Button>
              <Button variant="primary" isDisabled={!reopenReason.trim() || reopenCheck.isPending} isPending={doReopen.isPending} onPress={() => doReopen.mutate(reopenReason.trim())}>
                Reopen order
              </Button>
            </>
          )
        }
      >
        {reopenRefusal ? (
          <div className="flex flex-col gap-3 pt-2">
            <p>{reopenRefusal.message}</p>
            {reopenRefusal.remedy ? <p className="text-ink-2">{reopenRefusal.remedy}</p> : null}
          </div>
        ) : reopenCheck.isPending ? (
          <Skeleton lines={3} />
        ) : (
          <div className="flex flex-col gap-3 pt-2">
            <p>Reverses every payment on this order and unlocks its bills, so it can be paid again. Same business day only.</p>
            <TextField label="Reason" value={reopenReason} onChange={setReopenReason} placeholder="Wrong items were paid for" autoFocus />
            <InlineError error={doReopen.error} />
          </div>
        )}
      </Dialog>
    </Sheet>
  );
}
