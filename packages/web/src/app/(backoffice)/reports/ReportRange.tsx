"use client";

import { DateField } from "@sail/ui";
import { useState, type ReactNode } from "react";
import { OutletChoice, useOutletChoice } from "@/components/backoffice/OutletChoice";
import type { Outlet } from "@/lib/api/types";
import type { Scope } from "@/lib/cookies";
import { useBusinessDate } from "@/lib/business-date";
import { useUrlState } from "@/lib/url-state";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Outlet and business-date range for the register's reports (`from`/`to` as YYYY-MM-DD). By default the register's
 * business day, which the page reads from the register: not the clock, so the server render and the browser agree.
 * The range and outlet live in the address (`?outlet=…&from=…&to=…`), so a refresh or a shared link keeps them.
 */
export function useReportRange(outlets: Outlet[], scope: Scope, initialOutletId: string | null, today: string | null, initial?: { from: string | null; to: string | null }) {
  const outlet = useOutletChoice(outlets, scope, initialOutletId);
  // The server read today for the outlet it rendered; another outlet shown since (Back, a quick switch) has its own, as
  // its day cutoff may differ. Meanwhile the range is empty and the report waits, rather than show another day.
  const otherDay = useBusinessDate(outlet.outletId !== initialOutletId ? outlet.outletId : null);
  const day = (outlet.outletId === initialOutletId ? today : otherDay) ?? "";
  // A range from the address or picked by hand stays; until then the range is the outlet's business day.
  const [picked, setPicked] = useState<{ from: string; to: string } | null>(() => (initial?.from || initial?.to ? { from: initial.from ?? today ?? "", to: initial.to ?? today ?? "" } : null));
  const from = picked?.from ?? day;
  const to = picked?.to ?? day;
  const setFrom = (v: string) => setPicked({ from: v, to });
  const setTo = (v: string) => setPicked({ from, to: v });
  const valid = DATE.test(from) && DATE.test(to) && from <= to;
  useUrlState({ outlet: outlet.scoped ? null : outlet.outletId, from: DATE.test(from) ? from : null, to: DATE.test(to) ? to : null });
  return { ...outlet, from, to, setFrom, setTo, valid, waiting: !picked && !day && outlet.outletId !== null, query: { outlet_id: outlet.outletId ?? undefined, from, to } };
}

/** The range's lines for an export: outlet name and ISO dates. */
export function rangeScope(outlets: Outlet[], range: ReturnType<typeof useReportRange>): [string, string][] {
  return [
    ["Outlet", outlets.find((o) => o.id === range.outletId)?.name ?? ""],
    ["From", range.from],
    ["To", range.to],
  ];
}

/** The From and To fields of a business-date range; also the Orders page's range. From and To sit inside their fields. */
export function DateRangeFields({ from, to, setFrom, setTo, isInvalid }: { from: string; to: string; setFrom: (v: string) => void; setTo: (v: string) => void; isInvalid: boolean }) {
  return (
    <>
      <DateField aria-label="From" prefix="From" value={from} onChange={setFrom} className="w-[240px]" />
      <DateField aria-label="To" prefix="To" value={to} onChange={setTo} className="w-[240px]" errorMessage="The start date must not be after the end date." isInvalid={isInvalid} />
    </>
  );
}

/** The report's filters; `children` are its own filters after the dates, `actions` its export at the row's end. */
export function ReportRange({ outlets, scope, range, children, actions }: { outlets: Outlet[]; scope: Scope; range: ReturnType<typeof useReportRange>; children?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-start gap-3 print:hidden">
      <OutletChoice outlets={outlets} scope={scope} outletId={range.outletId} onChange={range.setOutletId} />
      {/* From and To sit inside their fields, so the row lines up with the outlet choice beside it. */}
      <DateRangeFields from={range.from} to={range.to} setFrom={range.setFrom} setTo={range.setTo} isInvalid={!range.valid && !range.waiting} />
      {children}
      {actions ? <div className="ml-auto flex items-center gap-2">{actions}</div> : null}
    </div>
  );
}
