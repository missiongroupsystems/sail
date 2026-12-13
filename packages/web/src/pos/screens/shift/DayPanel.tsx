"use client";

import { Button, cx, Money, Sheet, useLocale } from "@sail/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { toApiError } from "@/lib/api";
import { closeBusinessDay } from "../../api/register";
import { usePos } from "../../components/PosContext";
import { useOpenOrders, useShifts } from "../../hooks/queries";
import { useApi } from "../../hooks/useApi";
import { roleAtLeast } from "../../hooks/useOrderActions";
import { dayPanelClosed, dayPanelDay } from "../../lib/day-close";
import { ORDER_TYPE_LABEL } from "../../lib/format";
import { useDayCloseStore, useUiStore } from "../../state/ui";

/**
 * The day the panel shows closed, and the day it names (lib/day-close), with this station's close until the floor is read
 * again: the figures beside the panel read the same.
 */
export function usePanelDay(outletId: string, floor: Parameters<typeof dayPanelClosed>[1]) {
  const closed = useDayCloseStore((s) => (s.justClosed?.outletId === outletId ? s.justClosed : null));
  return { closed: dayPanelClosed(closed, floor), day: dayPanelDay(closed, floor) };
}

/**
 * "The day": closing the business day, for a Manager, once every shift of it is closed. The day is the register's
 * `day_to_close`: the night just traded until it is closed, even past the cutoff; once it is, the night shows closed
 * until the new day is traded. The register snapshots the Z-report;
 * open orders are listed in the confirmation first. On the Shift page it sits beside the station's shift.
 */
export function DayPanel({ className, layout = "panel" }: { className?: string; layout?: "panel" | "row" }) {
  const { clock, businessDay } = useLocale();
  const api = useApi();
  const qc = useQueryClient();
  const { station, staff, offline, tablesById, floor } = usePos();
  const notify = useUiStore((s) => s.notify);
  const [busy, setBusy] = useState(false);
  // One tap, one close: set before the request, so a second tap before the re-render sends nothing.
  const sending = useRef(false);
  // The register says when the clock's day was closed early, or the night was closed and the new day has no trading yet
  // (however this page was opened); the next day can be closed once it has started and been traded. The day named,
  // offered and sent: what the panel names is what the register closes.
  const { closed: closedDay, day } = usePanelDay(station.outlet_id, floor);
  const closedAt = closedDay?.at ?? null;
  // The day the confirm sheet was opened on: it closes once the panel offers another day or shows the day closed (another
  // iPad closed it, or the clock passed the cutoff), so it never confirms a day the panel no longer offers.
  const [confirming, setConfirming] = useState<string | null>(null);
  const confirmOpen = confirming !== null && confirming === day && !closedAt;
  useEffect(() => {
    if (confirming !== null && !confirmOpen) setConfirming(null);
  }, [confirming, confirmOpen]);
  const openOrders = useOpenOrders(station.outlet_id);
  // The register refuses a day close while a shift of that day is open: the button says so instead of offering it (review
  // 4 U7). A drawer of the next day, opened before the night was closed, does not hold it.
  const openShifts = useShifts(station.outlet_id, "open");
  const shiftsOpen = (openShifts.data ?? []).filter((x) => x.business_date === day).length;
  // That day's orders only, as the register counts them.
  const stillOpen = (openOrders.data ?? []).filter((o) => o.business_date === day);
  const canCloseDay = roleAtLeast(staff.role, "manager");

  const closeDay = async () => {
    if (!day || sending.current) return;
    sending.current = true;
    setBusy(true);
    try {
      const res = await closeBusinessDay(api, station.outlet_id, day);
      useDayCloseStore.getState().setJustClosed({ outletId: station.outlet_id, at: res.closed_at, day: res.business_date });
      setConfirming(null);
      notify({ text: `Business day ${businessDay(res.business_date)} closed`, tone: "success" }, 5000);
      // The day rolls over at once: the floor's business day, the shifts and every report are read again, not on a reload.
      void qc.invalidateQueries({ queryKey: ["pos", "z-report", station.outlet_id] });
      void qc.invalidateQueries({ queryKey: ["pos", "floor", station.outlet_id] });
      void qc.invalidateQueries({ queryKey: ["pos", "shifts", station.outlet_id] });
      void qc.invalidateQueries({ queryKey: ["pos", "orders"] });
    } catch (e) {
      const err = toApiError(e);
      notify({ text: err.message, remedy: err.remedy ?? null, tone: "alert" }, 8000);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  const line = closedAt
    ? // The day closed is named: once it closes the register is on the next one, which the panel lists above (T8 bug 4).
      `Business day ${businessDay(closedDay!.day)} closed at ${clock(closedAt)}.`
    : !canCloseDay
      ? "Closing the business day needs a Manager."
      : openShifts.isError
        ? "Couldn't check open shifts."
        : shiftsOpen > 0
        ? `Close every shift first (${shiftsOpen} open).`
        : "Close the business day once every shift is closed. The register snapshots the Z-report.";
  // Secondary: the screen's one primary is the shift's own action (Open shift or Close shift).
  const button = (
    <Button size="lg" variant="secondary" isDisabled={offline || busy || !canCloseDay || Boolean(closedAt) || !day || shiftsOpen > 0 || openShifts.isPending || openShifts.isError} isPending={busy} onPress={() => setConfirming(day)} className={layout === "panel" ? "w-full" : undefined}>
      {offline ? "Offline" : closedAt ? "Business day closed" : "Close the business day…"}
    </Button>
  );

  return (
    <>
      {layout === "row" ? (
        <section className={cx("flex flex-wrap items-center justify-between gap-3 rounded-panel border border-rule bg-surface px-5 py-4", className)} aria-label="The day">
          <p className="min-w-0 flex-1 text-body text-ink-2">{line}</p>
          {button}
        </section>
      ) : (
        <section className={cx("flex flex-col overflow-hidden rounded-panel border border-rule bg-surface", className)} aria-label="The day">
          <h2 className="border-b border-rule px-5 py-3.5 font-heading text-[16px] font-semibold text-ink">The day</h2>
          <div className="flex flex-col gap-4 px-5 py-4">
            <dl className="flex flex-col gap-2 text-body">
              <div className="flex items-baseline justify-between gap-4">
                <dt className="text-ink-2">Business day</dt>
                <dd className="text-ink">{day ? businessDay(day) : "—"}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-4">
                <dt className="text-ink-2">Orders open</dt>
                <dd className="text-ink tabular">{openOrders.data ? stillOpen.length : "—"}</dd>
              </div>
            </dl>
            <p className="text-body text-ink-2">{line}</p>
            {button}
          </div>
        </section>
      )}

      <Sheet labelledClose
        isOpen={confirmOpen}
        onOpenChange={(o) => (!o ? setConfirming(null) : undefined)}
        title={day ? `Close business day ${businessDay(day)}?` : "Close the business day?"}
        description="The register snapshots the Z-report as it stands now. Every shift must be closed first."
        isDismissable={!busy}
        footer={
          <>
            <Button size="lg" variant="quiet" isDisabled={busy} onPress={() => setConfirming(null)} className="mr-auto">
              Keep the day open
            </Button>
            {/* The register refuses a close with today's orders open: the close is offered once none is (T8 bug 3). */}
            <Button size="lg" variant="primary" isDisabled={offline || busy || openOrders.isPending || openOrders.isError || stillOpen.length > 0} isPending={busy} onPress={closeDay}>
              Close business day
            </Button>
          </>
        }
      >
        {stillOpen.length > 0 ? (
          <div className="flex flex-col gap-2">
            <p className="text-line text-ink">{stillOpen.length === 1 ? "1 order is still open:" : `${stillOpen.length} orders are still open:`}</p>
            <ul className="flex flex-col">
              {stillOpen.slice(0, 8).map((o) => (
                <li key={o.id} className="flex min-h-11 items-center justify-between gap-3 hairline-b text-body text-ink">
                  <span>
                    {o.order_no}
                    {o.table_id ? ` · Table ${tablesById.get(o.table_id)?.name ?? ""}` : ` · ${ORDER_TYPE_LABEL[o.order_type]}`}
                  </span>
                  <Money cents={o.totals.total} size="body" />
                </li>
              ))}
            </ul>
            {stillOpen.length > 8 ? <p className="text-body text-ink-2">and {stillOpen.length - 8} more, in Orders.</p> : null}
            <p className="text-body text-ink-2">Pay or cancel {stillOpen.length === 1 ? "it" : "them"} first. The register closes the day once no order of it is open.</p>
          </div>
        ) : (
          <p className="text-body text-ink-2">{openOrders.isPending ? "Checking for open orders…" : openOrders.isError ? "Couldn't check open orders." : "No orders are open."}</p>
        )}
      </Sheet>
    </>
  );
}
