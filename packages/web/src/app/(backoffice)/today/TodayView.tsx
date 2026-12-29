"use client";

import { BellRing, Printer, QrCode } from "lucide-react";
import { Badge, Button, Dialog, EmptyState, InlineError, Money, PageHeader, Panel, Skeleton, Stat, StatusDot, taxRows, TextField, useLocale } from "@sail/ui";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useMemo, useState, type ReactNode } from "react";
import { label, ORDER_TYPE_LABEL } from "@/components/backoffice/labels";
import { choosableOutlets, OutletChoice, useOutletChoice } from "@/components/backoffice/OutletChoice";
import { isLate, JobRowActions, RerouteDialog, useJobMutations } from "@/components/backoffice/PrintJobActions";
import { boKeys, can, formatElapsed, plural, REQUEST_TYPE_LABEL, type FloorSnapshot, type GuestRound, type PrintJob, type ServiceRequest, type Shift, type ZReport, type ZReportWithheld, isWithheld, shiftLabel } from "@/components/backoffice/register";
import { RelayStatus } from "@/components/backoffice/RelayPairingPanel";
import { SetupChecklist } from "@/components/backoffice/SetupChecklist";
import { StatTile, StatTiles } from "@/components/backoffice/StatTiles";
import { Warnings } from "@/components/backoffice/Warnings";
import { req, type ApiError } from "@/lib/api";
import { api } from "@/lib/api.browser";
import { orderServiceTables } from "./service-order";
import type { Outlet } from "@/lib/api/types";
import type { Scope } from "@/lib/cookies";
import { useSession } from "@/lib/session-context";
import { useScope } from "@/components/ScopeState";
import { orderJobs } from "../printing/jobs/PrintJobsView";
import { useCan } from "@/lib/can";

const POLL = 15_000;

/**
 * Today: what needs a person now, for one outlet. Trays first; the
 * day's figures last and quiet. Everything polls the register every 15 s.
 */
export function TodayView({ outlets, scope, initialOutletId, initialDescription }: { outlets: Outlet[]; scope: Scope; initialOutletId: string | null; initialDescription: string }) {
  const { clock, dayClock, businessDay } = useLocale();
  const { me, merchant } = useSession();
  const qc = useQueryClient();
  const { outletId, setOutletId } = useOutletChoice(outlets, scope, initialOutletId);
  const scopeBrandId = useScope(scope).brandId;
  const canDecide = can(me, "rounds.accept");
  const canAck = can(me, "service_requests.acknowledge");
  // What this role may read: a Server sees no takings, and only a Manager or above has the Reports pages.
  const canZ = useCan("business_days.z_report").ok;
  const canReports = useCan("reports.daily").ok;
  const [note, setNote] = useState<{ text: string; warnings: string[] } | null>(null);
  const [rejecting, setRejecting] = useState<GuestRound | null>(null);
  const [rejectReason, setRejectReason] = useState("");
  const [rerouteLate, setRerouteLate] = useState(false);

  const enabled = outletId !== null;
  const id = outletId ?? "";
  const [floor, rounds, requests, late, relays, shifts, z] = useQueries({
    queries: [
      { queryKey: boKeys.floor(id), queryFn: () => req(api.GET("/v1/outlets/{id}/floor", { params: { path: { id } } })).then((r) => r.data as unknown as FloorSnapshot), enabled, refetchInterval: POLL },
      { queryKey: boKeys.rounds(id), queryFn: () => req(api.GET("/v1/outlets/{id}/rounds", { params: { path: { id }, query: { status: "pending" } } })).then((r) => r.data as unknown as GuestRound[]), enabled, refetchInterval: POLL },
      { queryKey: boKeys.serviceRequests(id), queryFn: () => req(api.GET("/v1/outlets/{id}/service-requests", { params: { path: { id }, query: { status: "open" } } })).then((r) => r.data as unknown as ServiceRequest[]), enabled, refetchInterval: POLL },
      { queryKey: boKeys.printJobs(id, { late: "true", with_expired: "true" }), queryFn: () => req(api.GET("/v1/outlets/{id}/print-jobs", { params: { path: { id }, query: { late: "true", with_expired: "true", limit: 100 } } })).then((r) => r.data), enabled, refetchInterval: POLL },
      { queryKey: [...boKeys.relays(id), { includeArchived: false }], queryFn: () => req(api.GET("/v1/relays", { params: { query: { outlet_id: id } } })).then((r) => r.data), enabled, refetchInterval: POLL },
      { queryKey: boKeys.shifts(id, { status: "open" }), queryFn: () => req(api.GET("/v1/outlets/{id}/shifts", { params: { path: { id }, query: { status: "open" } } })).then((r) => r.data as unknown as Shift[]), enabled, refetchInterval: POLL },
      // The register's current business day (its cutoff, and the next day after an early close), not the browser's date.
      { queryKey: boKeys.zReport(id, "current", null), queryFn: () => req(api.GET("/v1/outlets/{id}/z-report", { params: { path: { id } } })).then((r) => r.data as unknown as ZReport | ZReportWithheld), enabled: enabled && canZ, refetchInterval: POLL },
    ],
  });
  // A role below Manager gets no money figure while a drawer is open (a blind count); the counts still show.
  const zMoney = z.data && !isWithheld(z.data) ? z.data : undefined;
  const printers = useQuery({
    queryKey: boKeys.printers(id),
    queryFn: () => req(api.GET("/v1/printers", { params: { query: { outlet_id: id, include_archived: "true" } } })).then((r) => r.data),
    enabled,
    staleTime: 60_000,
  });

  const lateJobs = useMemo(() => orderJobs((late.data ?? []).filter(isLate)), [late.data]);
  // Tickets that expired today without printing: shown until reprinted or the day closes, never rerouted.
  const expiredJobs = useMemo(() => orderJobs((late.data ?? []).filter((j) => j.status === "expired")), [late.data]);
  const notPrinted = useMemo(() => [...lateJobs, ...expiredJobs], [lateJobs, expiredJobs]);
  const offline = (relays.data ?? []).filter((r) => !r.archived && r.paired && !r.online);
  const unpaired = (relays.data ?? []).filter((r) => !r.archived && !r.paired);
  const seated = (floor.data?.tables ?? []).filter((t) => t.status !== "free");
  const onDone = (text: string, warnings: string[]) => setNote({ text, warnings });
  const { reroute } = useJobMutations(onDone);

  const refreshTrays = () => Promise.all([qc.invalidateQueries({ queryKey: boKeys.rounds(id) }), qc.invalidateQueries({ queryKey: boKeys.serviceRequests(id) }), qc.invalidateQueries({ queryKey: boKeys.floor(id) }), qc.invalidateQueries({ queryKey: ["print-jobs"] })]);
  const accept = useMutation<{ warnings: string[] }, ApiError, GuestRound>({
    mutationFn: (r) => req(api.POST("/v1/rounds/{id}/accept", { params: { path: { id: r.id } }, body: {} })),
    onSuccess: async (res, r) => {
      await refreshTrays();
      setNote({ text: `Accepted the QR order for ${r.table_name ?? "the table"}; the kitchen tickets are queued.`, warnings: res.warnings });
    },
  });
  const reject = useMutation<{ warnings: string[] }, ApiError, { round: GuestRound; reason: string }>({
    mutationFn: ({ round, reason }) => req(api.POST("/v1/rounds/{id}/reject", { params: { path: { id: round.id } }, body: { reason } })),
    onSuccess: async (res, { round }) => {
      await refreshTrays();
      setRejecting(null);
      setNote({ text: `Rejected the QR order for ${round.table_name ?? "the table"}. The guest sees the reason.`, warnings: res.warnings });
    },
  });
  const acknowledge = useMutation<{ warnings: string[] }, ApiError, ServiceRequest>({
    mutationFn: (r) => req(api.POST("/v1/service-requests/{id}/acknowledge", { params: { path: { id: r.id } }, body: {} })),
    onSuccess: refreshTrays,
  });

  const outlet = outlets.find((o) => o.id === outletId) ?? null;
  // The header names the shown outlet's business day (its cutoff, not the calendar), as every figure on the page does:
  // the server's for the outlet it rendered, then the floor's. While another outlet's loads, the line is a quiet
  // placeholder like the rest of the page: never the previous outlet's day under the new outlet's tab.
  const shownDate = floor.data?.business_date ? `Business day ${businessDay(floor.data.business_date)}` : outletId === initialOutletId ? initialDescription : null;
  const firstError = floor.error ?? rounds.error ?? requests.error ?? late.error ?? relays.error ?? shifts.error ?? z.error;

  return (
    <>
      <PageHeader title="Today" description={shownDate ?? <Skeleton inline className="w-44" />} />
      {/* The page is live: no clock or refresh note, and a failed fetch says so below. */}
      {choosableOutlets(outlets, outletId, scopeBrandId).length > 1 ? (
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <OutletChoice outlets={outlets} scope={scope} outletId={outletId} onChange={setOutletId} />
        </div>
      ) : null}

      {outlets.length === 0 ? (
        <EmptyState
          title="No outlets yet"
          hint={
            <>
              Add the first one in{" "}
              <Link href="/settings/outlets" className="text-ink underline underline-offset-4 max-sm:inline-flex max-sm:min-h-11 max-sm:items-center">
                Settings
              </Link>
              .
            </>
          }
        />
      ) : null}
      <InlineError error={firstError as ApiError | null} className="mb-4" />
      {note ? (
        <div className="mb-6 flex flex-col gap-2 rounded-[14px] bg-surface-2 px-5 py-3" role="status">
          <p className="text-body text-ink">{note.text}</p>
          <Warnings warnings={note.warnings} />
        </div>
      ) : null}

      {outlet ? (
        <StatTiles className="mb-6">
          <StatTile label="Net sales" value={zMoney ? <Money cents={zMoney.sales.net} size="title" /> : "—"} caption={z.data && !zMoney ? "Shows once shifts are closed" : undefined} />
          <StatTile label="Orders completed" value={z.data ? z.data.orders.count : "—"} />
          <StatTile label="Guests" value={z.data ? z.data.orders.covers : "—"} />
          <StatTile label="Open now" value={floor.data ? floor.data.open_orders : "—"} />
        </StatTiles>
      ) : null}
      {outlet ? <SetupChecklist outletId={outlet.id} tableCount={floor.data ? floor.data.tables.length : null} /> : null}
      {outlet ? (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <div className="flex flex-col gap-6">
            <Panel title="Service" body="flush" aside={floor.data ? `${seated.length} of ${floor.data.tables.length} seated` : "loading"}>
              {floor.data ? (
                seated.length === 0 && floor.data.other_orders.length === 0 ? (
                  <EmptyState variant="quiet" className="px-5 py-4" title="No open orders" hint="Tables and takeaway orders appear here as stations open them." />
                ) : (
                  <ul className="flex flex-col divide-y divide-rule-subtle">
                    {orderServiceTables(seated)
                      .map((t) => (
                        <li key={t.id}>
                          <RowLink href={t.order ? `/orders?order=${t.order.id}` : null}>
                          <span className="inline-flex flex-wrap items-baseline gap-2">
                            <span className="text-line text-ink">{t.name}</span>
                            <StatusDot status={t.status === "bill_requested" ? "bill" : t.status === "sent" ? "sent" : t.status === "paid" ? "paid" : "seated"} label={t.status === "bill_requested" ? "Bill requested" : t.status === "sent" ? "Sent" : t.status === "paid" ? "Paid" : "Seated"} muted />
                            {t.order?.pax ? <span className="text-caption text-ink-2">{plural(t.order.pax, "guest")}</span> : null}
                            {t.order?.pending_rounds ? <Badge tone="bill">{plural(t.order.pending_rounds, "QR round")} waiting</Badge> : null}
                            {t.requests_waiting ? <Badge tone="alert">{plural(t.requests_waiting, "request")}</Badge> : null}
                          </span>
                          <span className="tabular text-ink-2">
                            {t.order ? <><Money cents={t.order.total} /> · {formatElapsed(t.order.elapsed_seconds)}</> : null}
                          </span>
                          </RowLink>
                        </li>
                      ))}
                    {floor.data.other_orders.map((o) => (
                      <li key={o.id}>
                        <RowLink href={`/orders?order=${o.id}`}>
                        <span className="inline-flex flex-wrap items-baseline gap-2">
                          <span className="text-line text-ink">{label(ORDER_TYPE_LABEL, o.order_type)}</span>
                          <span className="text-ink-2">{o.customer_ref?.name || o.customer_ref?.mobile || ""}</span>
                          {o.ready_by ? <span className="text-caption text-ink-2">ready by {clock(o.ready_by)}</span> : null}
                        </span>
                        <span className="tabular text-ink-2">
                          <span className="text-caption tabular">{o.order_no}</span> · <Money cents={o.total} />
                        </span>
                        </RowLink>
                      </li>
                    ))}
                  </ul>
                )
              ) : null}
            </Panel>

            <Panel title="QR orders waiting" body="flush" aside={rounds.data ? `${rounds.data.length}` : "loading"}>
              {rounds.data && rounds.data.length === 0 ? <EmptyState variant="centred" icon={QrCode} className="py-8" title="No QR orders waiting" /> : null}
              <ul className="flex flex-col divide-y divide-rule-subtle">
                {(rounds.data ?? []).map((r) => (
                  <li key={r.id} className="flex flex-col gap-1 px-5 py-3">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                      <span className="inline-flex flex-wrap items-baseline gap-2">
                        <span className="text-line text-ink">{r.table_name ?? "Table"}</span>
                        {r.guest_name ? <span className="text-ink-2">{r.guest_name}</span> : null}
                        <span className="text-caption text-ink-2 tabular">submitted {clock(r.submitted_at)} · waiting {formatElapsed((Date.now() - new Date(r.submitted_at).getTime()) / 1000)}</span>
                      </span>
                      {canDecide ? (
                        <span className="inline-flex gap-1">
                          <Button variant="quiet" className="min-h-9 max-sm:min-h-11 px-2.5 text-caption text-status-alert" onPress={() => { setRejectReason(""); setRejecting(r); }}>
                            Reject…
                          </Button>
                          <Button variant="primary" className="min-h-9 max-sm:min-h-11 px-3 text-caption" onPress={() => accept.mutate(r)} isPending={accept.isPending && accept.variables?.id === r.id}>
                            Accept
                          </Button>
                        </span>
                      ) : null}
                    </div>
                    <p className="text-caption text-ink-2">
                      {r.lines.map((l) => `${l.quantity}× ${l.name}${l.modifiers.length ? ` (${l.modifiers.join(", ")})` : ""}`).join(" · ")}
                      {r.notes ? ` · “${r.notes}”` : ""}
                    </p>
                  </li>
                ))}
              </ul>
              <InlineError error={accept.error} className="mx-5 my-3" />
            </Panel>

            <Panel title="Table requests" body="flush" aside={requests.data ? `${requests.data.length}` : "loading"}>
              {requests.data && requests.data.length === 0 ? <EmptyState variant="centred" icon={BellRing} className="py-8" title="No table requests" /> : null}
              <ul className="flex flex-col divide-y divide-rule-subtle">
                {(requests.data ?? []).map((r) => (
                  <li key={r.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-5 py-3">
                    <span className="inline-flex flex-wrap items-baseline gap-2">
                      <span className="text-line text-ink">{r.table_name ?? "Table"}</span>
                      <Badge tone="bill">{label(REQUEST_TYPE_LABEL, r.type)}</Badge>
                      {r.guest_name ? <span className="text-ink-2">{r.guest_name}</span> : null}
                      <span className="text-caption text-ink-2 tabular">{clock(r.created_at)} · waiting {formatElapsed((Date.now() - new Date(r.created_at).getTime()) / 1000)}</span>
                    </span>
                    {canAck ? (
                      <Button variant="quiet" className="min-h-9 max-sm:min-h-11 px-2.5 text-caption" onPress={() => acknowledge.mutate(r)} isPending={acknowledge.isPending && acknowledge.variables?.id === r.id}>
                        Done
                      </Button>
                    ) : null}
                  </li>
                ))}
              </ul>
              <InlineError error={acknowledge.error} className="mx-5 my-3" />
            </Panel>
          </div>

          <div className="flex flex-col gap-6">
            <Panel
              title="Tickets not printed"
              body="flush"
              aside={
                  lateJobs.length > 1 ? (
                    <Button variant="quiet" className="-mx-4 min-h-9 max-sm:min-h-11 text-caption" onPress={() => setRerouteLate(true)}>
                      {/* Counted: an expired ticket is listed too, but can only be reprinted. */}
                      {`Print ${lateJobs.length} on another printer`}
                    </Button>
                  ) : late.data ? (
                    `${notPrinted.length}`
                  ) : (
                    "loading"
                  )
                }
              >
              {late.data && notPrinted.length === 0 ? <EmptyState variant="centred" icon={Printer} className="py-8" title="Nothing waiting" hint={relays.data && relays.data.filter((r) => !r.archived).length === 0 ? undefined : "Every ticket printed within 10 seconds."} /> : null}
              <ul className="flex flex-col divide-y divide-rule-subtle">
                {notPrinted.map((j: PrintJob) => (
                  <li key={j.id} className="flex flex-col gap-1 px-5 py-3">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-4">
                      <span className="text-ink">
                        {(printers.data ?? []).find((p) => p.id === j.printer_id)?.name ?? "Printer"}
                        <span className="text-caption text-ink-2"> · {label({ kitchen: "kitchen ticket", void: "void ticket", reprint: "reprint", test: "test print", receipt: "receipt", refund_receipt: "refund receipt", prebill: "pre-bill" }, j.kind)}</span>
                      </span>
                      {j.status === "expired" ? <Badge tone="neutral">Expired, not printed</Badge> : <span className="tabular text-status-alert">{formatElapsed(j.age_seconds)}</span>}
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-x-4">
                      <span className="text-caption text-ink-2">
                        {j.attempts ? `${plural(j.attempts, "attempt")}` : "not yet attempted"}
                        {j.last_error && j.status !== "expired" ? ` · ${j.last_error}` : ""}
                      </span>
                      <JobRowActions job={j} printers={printers.data ?? []} onDone={onDone} compact />
                    </div>
                  </li>
                ))}
              </ul>
            </Panel>

            <Panel title="Print hub" body="flush" aside={relays.data ? `${relays.data.filter((r) => !r.archived).length}` : "loading"}>
              {relays.data && relays.data.filter((r) => !r.archived).length === 0 ? (
                <EmptyState
                  variant="quiet"
                  className="px-5 py-4"
                  title="No print hub at this outlet"
                  hint={
                    <>
                      Nothing will print until one is paired in{" "}
                      <Link href="/printing/relays" className="text-ink underline underline-offset-4 max-sm:inline-flex max-sm:min-h-11 max-sm:items-center">
                        Printing
                      </Link>
                      .
                    </>
                  }
                />
              ) : null}
              {relays.data && offline.length === 0 && unpaired.length === 0 && relays.data.filter((r) => !r.archived).length > 0 ? <EmptyState variant="quiet" className="px-5 py-4" title="Nothing waiting" hint={`${plural(relays.data.filter((r) => !r.archived).length, "print hub")} online.`} /> : null}
              <ul className="flex flex-col divide-y divide-rule-subtle">
                {[...offline, ...unpaired].map((r) => (
                  <li key={r.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 px-5 py-3">
                    <span className="inline-flex flex-wrap items-baseline gap-2">
                      <span className="text-line text-ink">{r.name}</span>
                      <RelayStatus relay={r} />
                    </span>
                    <span className="text-caption text-ink-2 tabular">{r.last_seen_at ? `last seen ${dayClock(r.last_seen_at)}` : "never seen"}</span>
                  </li>
                ))}
              </ul>
              {offline.length ? <p className="border-t border-rule-subtle px-5 py-3 text-caption text-ink-2">Check the print hub is powered and on the network. Tickets stay queued until it returns.</p> : null}
            </Panel>

            <Panel
              title={
                canReports ? (
                  <Link href="/reports/shifts" className="underline-offset-4 hover:underline max-sm:inline-flex max-sm:min-h-11 max-sm:items-center">
                    Open shifts
                  </Link>
                ) : (
                  "Open shifts"
                )
              }
              body="flush" aside={shifts.data ? `${shifts.data.length}` : "loading"}>
              {shifts.data && shifts.data.length === 0 ? <EmptyState variant="quiet" className="px-5 py-4" title="No open shift" hint="Stations open a shift with a counted float." /> : null}
              <ul className="flex flex-col divide-y divide-rule-subtle">
                {(shifts.data ?? []).map((s) => (
                  <li key={s.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 px-5 py-3">
                    <span className="inline-flex flex-wrap items-baseline gap-2">
                      <span className="text-line text-ink">{shiftLabel(s)}</span>
                      <span className="text-caption text-ink-2">{s.opened_by ? `${s.opened_by} · ` : ""}since {clock(s.opened_at)}</span>
                    </span>
                    <span className="tabular text-ink-2">
                      float <Money cents={s.float_cents} />
                    </span>
                  </li>
                ))}
              </ul>
            </Panel>

            {canZ ? (
            <Panel title="Today so far" body="flush" aside={z.data ? undefined : "loading"}>
              {z.data && !zMoney ? (
                <p className="px-5 py-4 text-body text-ink-2">The money figures show once every open shift is closed, so the drawer count stays blind.</p>
              ) : null}
              {zMoney ? (
                <div className="flex flex-col gap-4 px-5 py-4">
                  <div className="flex flex-wrap gap-x-10 gap-y-4">
                    {/* One basis for the page, after refunds: the tile's net sales and the tax due, as the register reports both. */}
                    {zMoney.tax_due
                      ? zMoney.tax_due.map((t, i) => <Stat key={`due:${i}:${t.name}`} label={`${t.name} due`} value={<Money cents={t.amount} size="heading" />} />)
                      : [...taxRows(zMoney.sales.taxes, merchant.settings.tax_mode).before, ...taxRows(zMoney.sales.taxes, merchant.settings.tax_mode).after].map((t) => <Stat key={t.key} label={t.label} value={<Money cents={t.amount} size="heading" />} />)}
                    {zMoney.refunds.count ? <Stat label="Refunded" value={<Money cents={zMoney.refunds.amount} size="heading" />} hint={plural(zMoney.refunds.count, "refund")} /> : null}
                  </div>
                  <ul className="flex flex-wrap gap-x-10 gap-y-3">
                    {zMoney.tenders.map((t) => (
                      <li key={t.tender_type_id} className="flex flex-col">
                        <span className="text-caption text-ink-2">{t.tender}</span>
                        <span className="tabular text-ink">
                          <Money cents={t.amount} /> <span className="text-caption text-ink-2">· {t.count}</span>
                        </span>
                      </li>
                    ))}
                    {zMoney.tenders.length === 0 ? <li className="text-caption text-ink-2">No payments yet.</li> : null}
                  </ul>
                  {canReports ? (
                    <p className="text-caption">
                      <Link href="/reports/z-report" className="text-ink underline underline-offset-4 max-sm:inline-flex max-sm:min-h-11 max-sm:items-center">
                        End of day report
                      </Link>
                    </p>
                  ) : null}
                </div>
              ) : null}
            </Panel>
            ) : null}
          </div>
        </div>
      ) : null}

      <Dialog
        isOpen={rejecting !== null}
        onOpenChange={(open) => !open && setRejecting(null)}
        title={rejecting ? `Reject the QR order for ${rejecting.table_name ?? "the table"}` : "Reject"}
        footer={
          <>
            <Button variant="quiet" onPress={() => setRejecting(null)} isDisabled={reject.isPending}>
              Cancel
            </Button>
            <Button variant="destructive" isDisabled={!rejectReason.trim()} isPending={reject.isPending} onPress={() => rejecting && reject.mutate({ round: rejecting, reason: rejectReason.trim() })}>
              Reject order
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3 pt-2">
          <p>The guest sees the reason on their phone. The items are removed and daily caps released.</p>
          <TextField label="Reason" value={rejectReason} onChange={setRejectReason} placeholder="Kitchen is closing" autoFocus />
          <InlineError error={reject.error} />
        </div>
      </Dialog>

      {rerouteLate ? (
        <RerouteDialog
          jobs={lateJobs}
          printers={printers.data ?? []}
          isOpen
          onClose={() => {
            setRerouteLate(false);
            reroute.reset();
          }}
          onReroute={(target) => reroute.mutate({ jobIds: lateJobs.map((j) => j.id), printerId: target }, { onSuccess: () => setRerouteLate(false) })}
          isPending={reroute.isPending}
          error={reroute.error}
        />
      ) : null}
    </>
  );
}

/** A Service row that opens its order in Orders; a row with no order is the same row without the link. */
function RowLink({ href, children }: { href: string | null; children: ReactNode }) {
  const row = "flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 px-5 py-3";
  return href ? (
    <Link href={href} className={`${row} outline-none hover:bg-surface-2 focus-visible:bg-surface-2`}>
      {children}
    </Link>
  ) : (
    <div className={row}>{children}</div>
  );
}
