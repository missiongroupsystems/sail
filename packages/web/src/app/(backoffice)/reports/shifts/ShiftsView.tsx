"use client";

import { BusinessDay, Badge, DataTable, DescriptionList, EmptyState, FilterTabs, Group, InlineError, Money, Sheet, type DataTableColumn, useLocale, DateField } from "@sail/ui";
import { useQuery } from "@tanstack/react-query";
import { keepWithinOutlet } from "@/lib/outlet-placeholder";
import { useMemo, useRef, useState } from "react";
import { ReportExport } from "@/components/backoffice/ReportExport";
import { ReportPrintHead } from "@/components/backoffice/ReportPrintHead";
import { useUrlState } from "@/lib/url-state";
import { localIso } from "@/lib/local-iso";
import { formatFloatCounts } from "@/lib/format";
import { OutletChoice, useOutletChoice } from "@/components/backoffice/OutletChoice";
import { boKeys, type Shift } from "@/components/backoffice/register";
import { ZReportBody } from "@/components/backoffice/ZReportBody";
import { req, type ApiError } from "@/lib/api";
import { api } from "@/lib/api.browser";
import type { Outlet } from "@/lib/api/types";
import type { Scope } from "@/lib/cookies";

const ANY = "__any__";

export function ShiftsView({ outlets, scope, initialOutletId, initialStatus, initialDate }: { outlets: Outlet[]; scope: Scope; initialOutletId: string | null; initialStatus?: "open" | "closed" | null; initialDate?: string | null }) {
  const { clock, dayClock, timeZone, money, businessDay } = useLocale();
  const { outletId, setOutletId, scoped } = useOutletChoice(outlets, scope, initialOutletId);
  const [status, setStatus] = useState<"open" | "closed" | null>(initialStatus ?? null);
  const [date, setDate] = useState(initialDate ?? "");
  const figures = useRef<HTMLDivElement>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  const filters = useMemo(() => ({ status: status ?? undefined, business_date: /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : undefined }), [status, date]);
  const shifts = useQuery<Shift[], ApiError>({
    queryKey: boKeys.shifts(outletId ?? "", filters),
    queryFn: () => req(api.GET("/v1/outlets/{id}/shifts", { params: { path: { id: outletId! }, query: filters } })).then((r) => r.data as unknown as Shift[]),
    enabled: outletId !== null,
    placeholderData: keepWithinOutlet(outletId),
    refetchInterval: 30_000,
  });
  const stations = useQuery({
    // Archived stations too: a past shift or report still names the station it ran on.
    queryKey: ["stations", outletId ?? "", "with-archived"],
    queryFn: () => req(api.GET("/v1/outlets/{id}/stations", { params: { path: { id: outletId! }, query: { include_archived: "true" } } })).then((r) => r.data),
    enabled: outletId !== null,
    staleTime: 60_000,
  });
  const stationName = (id: string | null) => (id ? (stations.data ?? []).find((s) => s.id === id)?.name ?? "Station" : "Outlet");
  const open = (shifts.data ?? []).find((s) => s.id === openId) ?? null;
  const validDate = /^\d{4}-\d{2}-\d{2}$/.test(date);
  // The filters live in the address, so a refresh or a shared link keeps them (A P14).
  useUrlState({ outlet: scoped ? null : outletId, status, date: validDate ? date : null });
  const exportScope: [string, string][] = [
    ["Outlet", outlets.find((o) => o.id === outletId)?.name ?? ""],
    ["Status", status === "open" ? "Open" : status === "closed" ? "Closed" : "Open and closed"],
    ["Business date", validDate ? date : "Any"],
  ];

  const variance = (s: Shift) => {
    if (s.variance_cents === null) return <span className="text-ink-2">—</span>;
    return <Money cents={s.variance_cents} signed className={s.variance_cents === 0 ? "text-status-paid" : "text-status-alert"} />;
  };

  const columns: DataTableColumn<Shift>[] = [
    { key: "opened_at", header: "Opened", sortable: true, isRowHeader: true, render: (s) => <time dateTime={localIso(s.opened_at, timeZone)} className="tabular whitespace-nowrap text-ink">{dayClock(s.opened_at)}</time> },
    { key: "business_date", header: "Business date", sortable: true, render: (s) => <span className="whitespace-nowrap text-ink-2"><BusinessDay value={s.business_date} /></span> },
    { key: "name", header: "Shift", sortValue: (s) => s.name ?? stationName(s.station_id), render: (s) => <span className="text-ink">{s.name ?? stationName(s.station_id)}{s.name && s.station_id ? <span className="text-caption text-ink-2"> · {stationName(s.station_id)}</span> : null}</span> },
    { key: "opened_by", header: "Opened by", sortable: true, render: (s) => <span className="text-ink-2">{s.opened_by ?? "—"}</span> },
    { key: "status", header: "Status", sortable: true, render: (s) => <Badge tone={s.status === "open" ? "seated" : "neutral"}>{s.status === "open" ? "Open" : "Closed"}</Badge> },
    { key: "float_cents", header: "Float", numeric: true, sortable: true, render: (s) => <Money cents={s.float_cents} /> },
    { key: "expected_cash_cents", header: "Expected", numeric: true, sortable: true, render: (s) => (s.expected_cash_cents === null ? <span className="text-ink-2">—</span> : <Money cents={s.expected_cash_cents} />) },
    { key: "counted_cash_cents", header: "Counted", numeric: true, sortable: true, render: (s) => (s.counted_cash_cents === null ? <span className="text-ink-2">—</span> : <Money cents={s.counted_cash_cents} />) },
    { key: "variance_cents", header: <span title="Counted minus expected, from the register">Variance</span>, numeric: true, sortable: true, render: variance },
    // Two lines on screen, two columns in the CSV (Closed, Closed by), as Opened and Opened by.
    { key: "closed_at", header: <span data-export-columns="Closed|Closed by">Closed</span>, sortable: true, render: (s) => (s.closed_at ? <span className="flex flex-col leading-5"><time data-export-part dateTime={localIso(s.closed_at, timeZone)} className="tabular whitespace-nowrap text-ink-2" title={dayClock(s.closed_at)}>{clock(s.closed_at)}</time>{s.closed_by ? <span data-export-part className="text-[12.5px] leading-4 text-ink-3">{s.closed_by}</span> : null}</span> : <span className="text-ink-2">—</span>) },
  ];

  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-3 print:hidden">
        <OutletChoice outlets={outlets} scope={scope} outletId={outletId} onChange={setOutletId} />
        <FilterTabs
          aria-label="Status"
          className="self-center"
          selectedId={status ?? ANY}
          onSelect={(k) => setStatus(k === ANY ? null : (k as "open" | "closed"))}
          options={[
            { id: ANY, label: "Open and closed" },
            { id: "open", label: "Open" },
            { id: "closed", label: "Closed" },
          ]}
        />
        <DateField aria-label="Business date" value={date} onChange={setDate} placeholder="Any date" className="w-[200px]" />
        <div className="ml-auto">
          <ReportExport title="Shifts" scope={exportScope} fileName={`shifts${validDate ? `-${date}` : ""}${status ? `-${status}` : ""}`} target={figures} isDisabled={!shifts.data || shifts.isPlaceholderData} />
        </div>
      </div>

      {outlets.length === 0 ? (
        <EmptyState title="No outlets yet" hint="Shifts belong to an outlet." />
      ) : (
        <div ref={figures}>
        <ReportPrintHead title="Shifts" scope={exportScope} />
        <DataTable
          aria-label="Shifts"
          columns={columns}
          rows={shifts.data ?? []}
          rowKey={(s) => s.id}
          isLoading={shifts.isPending}
          className={shifts.isPlaceholderData ? "opacity-60" : undefined}
          defaultSort={{ column: "opened_at", direction: "descending" }}
          onRowAction={(s) => setOpenId(s.id)}
          emptyState={<EmptyState variant="centred" title="No shifts" hint="Stations open a shift with a counted float; closed shifts keep their Z figures here." />}
        />
        </div>
      )}
      <InlineError error={shifts.error} className="mt-4" />
      {/* The register sends up to 200 shifts, newest first: said only when the list reaches that. */}
      {(shifts.data ?? []).length >= 200 ? <p className="mt-3 text-caption text-ink-2 print:hidden">Up to 200 shifts, newest first.</p> : null}

      <Sheet isOpen={open !== null} onOpenChange={(o) => !o && setOpenId(null)} width="lg" title={open ? open.name ?? stationName(open.station_id) : "Shift"} description={open ? `${open.status === "open" ? "Open" : "Closed"} · ${businessDay(open.business_date)} · opened ${dayClock(open.opened_at)}${open.opened_by ? ` by ${open.opened_by}` : ""}` : undefined}>
        {open ? (
          <div className="flex flex-col gap-6">
            <Group>
              <DescriptionList
                layout="grid"
                className="px-4 py-3.5"
                items={[
                  { term: "Float", detail: <Money cents={open.float_cents} />, numeric: true },
                  { term: "Expected cash", detail: open.expected_cash_cents === null ? "—" : <Money cents={open.expected_cash_cents} />, numeric: true },
                  { term: "Counted", detail: open.counted_cash_cents === null ? "—" : <Money cents={open.counted_cash_cents} />, numeric: true },
                  { term: "Variance", detail: variance(open), numeric: true },
                  ...(open.variance_reason ? [{ term: "Variance reason", detail: open.variance_reason }] : []),
                  ...(open.closed_at ? [{ term: "Closed", detail: `${dayClock(open.closed_at)}${open.closed_by ? ` by ${open.closed_by}` : ""}` }] : []),
                ]}
              />
            </Group>
            {open.float_counts && Object.keys(open.float_counts).length ? (
              <p className="text-caption text-ink-2">
                Float counted by notes and coins: {formatFloatCounts(open.float_counts, money)}
              </p>
            ) : null}
            {open.summary ? <ZReportBody report={open.summary} stationName={(id) => stationName(id)} /> : <p className="text-ink-2">The Z figures are stored when the shift closes.</p>}
          </div>
        ) : null}
      </Sheet>
    </>
  );
}
