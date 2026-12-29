"use client";

import { BusinessDay, Button, Dialog, EmptyState, InlineError, Pill, Select, Skeleton, useLocale, DateField } from "@sail/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { keepWithinOutlet } from "@/lib/outlet-placeholder";
import { useRef, useState } from "react";
import { fileSlug, ReportExport } from "@/components/backoffice/ReportExport";
import { ReportPrintHead } from "@/components/backoffice/ReportPrintHead";
import { useUrlState } from "@/lib/url-state";
import { useBusinessDate } from "@/lib/business-date";
import { OutletChoice, useOutletChoice } from "@/components/backoffice/OutletChoice";
import { boKeys, can, rolesFor, type BusinessDayClose, type ZReport } from "@/components/backoffice/register";
import { ZReportBody } from "@/components/backoffice/ZReportBody";
import { dayClosedAt, dayCloseState } from "@/components/backoffice/day-close";
import { CloseDayButton } from "@/components/backoffice/CloseDayButton";
import { req, type ApiError } from "@/lib/api";
import { api } from "@/lib/api.browser";
import type { Outlet } from "@/lib/api/types";
import type { Scope } from "@/lib/cookies";
import { useSession } from "@/lib/session-context";

const ALL = "__all__";

export function ZReportView({ outlets, scope, initialOutletId, today, initialDate, initialStationId }: { outlets: Outlet[]; scope: Scope; initialOutletId: string | null; today: string | null; initialDate?: string | null; initialStationId?: string | null }) {
  const { dayClock, money, businessDay } = useLocale();
  const { me } = useSession();
  const qc = useQueryClient();
  const canClose = can(me, "business_days.close");
  const { outletId, setOutletId, scoped } = useOutletChoice(outlets, scope, initialOutletId);
  // The register's business day, read by the page: not the clock, so the server render and the browser agree. The
  // server read today for the outlet it rendered; another outlet shown since has its own (its cutoff may differ). A day
  // from the address or picked by hand stays.
  const current = useBusinessDate(outletId);
  const [picked, setDate] = useState<string | null>(initialDate ?? null);
  const date = picked ?? (outletId === initialOutletId ? today : current) ?? "";
  const [stationId, setStationId] = useState<string | null>(initialStationId ?? null);
  const figures = useRef<HTMLDivElement>(null);
  const [closed, setClosed] = useState<BusinessDayClose | null>(null);
  const [confirming, setConfirming] = useState(false);

  const stations = useQuery({
    // Archived stations too: a past shift or report still names the station it ran on.
    queryKey: ["stations", outletId ?? "", "with-archived"],
    queryFn: () => req(api.GET("/v1/outlets/{id}/stations", { params: { path: { id: outletId! }, query: { include_archived: "true" } } })).then((r) => r.data),
    enabled: outletId !== null,
    staleTime: 60_000,
  });
  const validDate = /^\d{4}-\d{2}-\d{2}$/.test(date);
  const report = useQuery<ZReport, ApiError>({
    queryKey: boKeys.zReport(outletId ?? "", date, stationId),
    queryFn: () => req(api.GET("/v1/outlets/{id}/z-report", { params: { path: { id: outletId! }, query: { business_date: date, station_id: stationId ?? undefined } } })).then((r) => r.data as unknown as ZReport),
    enabled: outletId !== null && validDate,
    placeholderData: keepWithinOutlet(outletId),
    refetchInterval: date === current ? 30_000 : false,
  });
  const close = useMutation<{ data: BusinessDayClose; warnings: string[] }, ApiError>({
    mutationFn: () => req(api.POST("/v1/outlets/{id}/business-days/close", { params: { path: { id: outletId! } }, body: { business_date: date } })).then((r) => r as unknown as { data: BusinessDayClose; warnings: string[] }),
    onSuccess: async (r) => {
      setClosed(r.data);
      setConfirming(false);
      await Promise.all([qc.invalidateQueries({ queryKey: ["z-report"] }), qc.invalidateQueries({ queryKey: ["business-date"] })]);
    },
  });
  // What is still open on that business day, listed before the day is closed.
  const stillOpen = useQuery({
    queryKey: ["z-report", "open-orders", outletId ?? "", date],
    queryFn: () => req(api.GET("/v1/outlets/{id}/orders", { params: { path: { id: outletId! }, query: { business_date: date, open_only: "true", limit: 500 } } })).then((r) => r.data as unknown as { id: string; order_no: string; totals: { total: number } }[]),
    enabled: confirming && outletId !== null && validDate,
  });
  // Closed here or before (another day, another browser): the register's report says so, and the close is not offered again.
  const closedAt = dayClosedAt(date, closed, report);
  const closedToday = closedAt !== null;
  const closeState = dayCloseState(date, closed, report);
  // A business day after today's has not started: there is nothing to close (live-test E-L17). Dates compare as YYYY-MM-DD.
  // The server read today for the outlet it rendered; another outlet chosen since has its own (its cutoff may differ).
  const outletToday = outletId === initialOutletId ? today : current;
  const notStarted = Boolean(outletToday && date && date > outletToday);
  const stationName = (id: string | null) => (id ? (stations.data ?? []).find((s) => s.id === id)?.name ?? "Station" : "All stations");
  // The day and station live in the address, so a refresh or a shared link keeps them (A P14).
  useUrlState({ outlet: scoped ? null : outletId, date: validDate ? date : null, station: stationId });
  const exportScope: [string, string][] = [
    ["Outlet", outlets.find((o) => o.id === outletId)?.name ?? ""],
    ["Business date", date],
    ["Station", stationName(stationId)],
    // The state the screen shows under the title, so a file of a day still open says so (review 2, N11).
    ...(closedToday ? [["Day", "Closed"] as [string, string]] : date === current ? [["Day", "Still open (figures so far)"] as [string, string]] : []),
  ];

  return (
    <>
      {/* Filters and actions share the top line, as on Sales and Items; the caption hangs below the actions. */}
      <div className="mb-6 flex flex-wrap items-start justify-between gap-3 print:hidden">
        <div className="flex flex-wrap items-end gap-3 max-sm:w-full">
          <OutletChoice outlets={outlets} scope={scope} outletId={outletId} onChange={setOutletId} />
          <DateField aria-label="Business date" value={date} onChange={setDate} placeholder="Choose a day" className="w-[200px] max-sm:w-full" />
          {/* Tills only: a kitchen display takes no payments, so it has no report of its own (final2 A P-A8). */}
          <Select aria-label="Station" variant="toolbar" size="sm" className="max-sm:w-full" selectedKey={stationId ?? ALL} onSelectionChange={(k) => setStationId(k === ALL ? null : k)} items={[{ id: ALL, label: "All stations" }, ...(stations.data ?? []).filter((s) => (!s.archived && s.kind !== "display") || s.id === stationId).map((s) => ({ id: s.id, label: s.name }))]} />
        </div>
        <div className="flex max-w-full flex-col items-end gap-1 max-sm:w-full max-sm:items-stretch">
          <div className="flex max-w-full items-center justify-end gap-2 max-sm:flex-wrap">
            <ReportExport title="End of day report" scope={exportScope} fileName={`end-of-day-report-${date}${stationId ? `-${fileSlug(stationName(stationId))}` : ""}`} target={figures} isDisabled={!report.data || report.isPlaceholderData} />
          <CloseDayButton state={closeState} blocked={!canClose || !outletId || !validDate || stationId !== null || notStarted} onPress={() => setConfirming(true)} />
        </div>
          <p className="text-caption text-ink-2">{closedAt ? null : !canClose ? rolesFor("business_days.close") : notStarted ? "That business day has not started yet" : stationId ? "Choose All stations to close the day" : "Close the day once every shift and order is closed"}</p>
        </div>
      </div>

      {closed ? (
        <div className="mb-6 flex flex-col gap-1 rounded-tile bg-surface-2 px-4 py-3" role="status">
          <p className="text-body text-ink">
            Business day <BusinessDay value={closed.business_date} /> closed at {dayClock(closed.closed_at)}. The figures below are as they stood at the close.
          </p>
        </div>
      ) : null}
      <InlineError error={close.error} className="mb-6" />
      <Dialog
        isOpen={confirming}
        onOpenChange={(open) => !open && setConfirming(false)}
        role="alertdialog"
        title={`Close business day ${businessDay(date)}?`}
        footer={
          <>
            <Button variant="quiet" onPress={() => setConfirming(false)}>
              Keep the day open
            </Button>
            <Button variant="primary" isPending={close.isPending} isDisabled={stillOpen.isPending} onPress={() => close.mutate()}>
              Close business day
            </Button>
          </>
        }
      >
        <p>This locks the day's figures. Close every shift and order first.</p>
        {stillOpen.isPending ? <p className="pt-2">Checking for open orders…</p> : null}
        {stillOpen.data && stillOpen.data.length > 0 ? (
          <div className="pt-3">
            <p className="text-ink">{stillOpen.data.length === 1 ? "1 order is still open:" : `${stillOpen.data.length} orders are still open:`}</p>
            <ul className="pt-1">
              {stillOpen.data.slice(0, 8).map((o) => (
                <li key={o.id} className="flex justify-between gap-3 tabular">
                  <span>{o.order_no}</span>
                  <span>{money(o.totals.total)}</span>
                </li>
              ))}
            </ul>
            {stillOpen.data.length > 8 ? <p>and {stillOpen.data.length - 8} more, in Orders.</p> : null}
            <p className="pt-2">Pay or cancel {stillOpen.data.length === 1 ? "it" : "them"} first, unless {stillOpen.data.length === 1 ? "it carries" : "they carry"} over to the next day.</p>
          </div>
        ) : stillOpen.data ? (
          <p className="pt-2">No orders are open.</p>
        ) : null}
        <InlineError error={close.error} />
      </Dialog>

      {/* The day's state under the filters (the day itself is in the date field); on paper the print head says it. */}
      {validDate && outletId && (closedToday || date === current) ? (
        <p className="mb-4 flex flex-wrap items-center gap-2 print:hidden">
          {closedToday ? <Pill size="sm" tone="paid">Closed</Pill> : <Pill size="sm" tone="seated">Day still open</Pill>}
        </p>
      ) : null}
      {outlets.length === 0 ? <EmptyState title="No outlets yet" hint="An end of day report belongs to an outlet." /> : null}
      {report.isPending && outletId ? <Skeleton lines={6} /> : null}
      <InlineError error={report.error} />
      {report.data ? (
        <div ref={figures} className={report.isPlaceholderData ? "opacity-60" : undefined}>
          <ReportPrintHead title="End of day report" scope={exportScope} />
          <ZReportBody report={report.data} stationName={stationName} />
        </div>
      ) : null}
    </>
  );
}
