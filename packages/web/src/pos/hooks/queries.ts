"use client";

import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import {
  findPosChannelLink,
  getMerchant,
  getFloor,
  getLayout,
  getMenu,
  getOrder,
  getZReport,
  listKitchenTickets,
  listManualRules,
  listOpenOrders,
  listOpenServiceRequests,
  listWaitingServiceRequests,
  listOutlets,
  listPendingRounds,
  listPrinters,
  listPrintJobs,
  listPaymentIntents,
  listRefunds,
  listRelays,
  listShifts,
  listStations,
  listStock,
  listTenderTypes,
  listTodaysOrders,
  listVoidReasons,
  quoteRefund,
} from "../api/register";
import type { CheckSnapshot, FloorSnapshot, OrderSnapshot, Shift, SnapshotLine } from "../api/types";
import { lateCourseNos, onOpenTicket, readsLate, registerOffset } from "../lib/courses";
import { useNow } from "../lib/device";
import { leftLateList, nextLateTickets, type LateTickets } from "../lib/late-tickets";
import { useApi } from "./useApi";

/** Query keys, by resource. The event store invalidates by these. */
export const posKeys = {
  all: ["pos"] as const,
  merchant: ["pos", "merchant"] as const,
  outlets: ["pos", "outlets"] as const,
  stations: (outletId: string) => ["pos", "stations", outletId] as const,
  channelLink: (outletId: string, brandId: string | null) => ["pos", "channel-link", outletId, brandId] as const,
  menu: (linkId: string) => ["pos", "menu", linkId] as const,
  layout: (layoutId: string) => ["pos", "layout", layoutId] as const,
  floor: (outletId: string) => ["pos", "floor", outletId] as const,
  orders: (outletId: string) => ["pos", "orders", outletId] as const,
  order: (orderId: string) => ["pos", "order", orderId] as const,
  rules: ["pos", "pricing-rules"] as const,
  voidReasons: ["pos", "void-reasons"] as const,
  tenderTypes: (outletId: string) => ["pos", "tender-types", outletId] as const,
  todaysOrders: (outletId: string, businessDate: string) => ["pos", "orders-today", outletId, businessDate] as const,
  refunds: (orderId: string) => ["pos", "refunds", orderId] as const,
  paymentIntents: (orderId: string) => ["pos", "payment-intents", orderId] as const,
  shifts: (outletId: string, status: "open" | "closed") => ["pos", "shifts", outletId, status] as const,
  zReport: (outletId: string, stationId: string | null, businessDate: string | null) => ["pos", "z-report", outletId, stationId, businessDate] as const,
  lateJobs: (outletId: string) => ["pos", "print-jobs", outletId, "late"] as const,
  orderJobs: (outletId: string, orderId: string) => ["pos", "print-jobs", outletId, "order", orderId] as const,
  recentJobs: (outletId: string) => ["pos", "print-jobs", outletId, "recent"] as const,
  printers: (outletId: string) => ["pos", "printers", outletId] as const,
  relays: (outletId: string) => ["pos", "relays", outletId] as const,
  rounds: (outletId: string) => ["pos", "rounds", outletId] as const,
  requests: (outletId: string) => ["pos", "service-requests", outletId] as const,
  waitingRequests: (outletId: string) => ["pos", "service-requests", outletId, "waiting"] as const,
  stock: (outletId: string) => ["pos", "stock", outletId] as const,
  kitchenTickets: (orderId: string) => ["pos", "kitchen-tickets", orderId] as const,
  /** The outlet's tickets still on the kitchen display (every destination), for the floor's late courses. */
  boardTickets: (outletId: string) => ["pos", "kitchen-board", outletId] as const,
  tipLeft: (checkId: string, refunded: number) => ["pos", "tip-left", checkId, refunded] as const,
};

/** The merchant's settings (signed in: a station without a PIN session may not read them). */
export function useMerchant(enabled = true) {
  const api = useApi();
  return useQuery({ queryKey: posKeys.merchant, queryFn: () => getMerchant(api), staleTime: 10 * 60_000, enabled });
}

export function useOutlet(outletId: string | null) {
  const api = useApi();
  return useQuery({
    queryKey: posKeys.outlets,
    queryFn: () => listOutlets(api),
    enabled: Boolean(outletId),
    staleTime: 10 * 60_000,
    select: (outlets) => outlets.find((o) => o.id === outletId) ?? null,
  });
}

export function useStations(outletId: string | null) {
  const api = useApi();
  return useQuery({ queryKey: posKeys.stations(outletId ?? ""), queryFn: () => listStations(api, outletId!), enabled: Boolean(outletId), staleTime: 10 * 60_000 });
}

export function useChannelLink(outletId: string | null, brandId: string | null) {
  const api = useApi();
  return useQuery({ queryKey: posKeys.channelLink(outletId ?? "", brandId), queryFn: () => findPosChannelLink(api, outletId!, brandId), enabled: Boolean(outletId), staleTime: 10 * 60_000 });
}

/** The compiled menu for the station's channel link: cached by `version`, refreshed when the register says the menu changed. */
export function useMenu(linkId: string | null | undefined) {
  const api = useApi();
  return useQuery({ queryKey: posKeys.menu(linkId ?? ""), queryFn: () => getMenu(api, linkId!), enabled: Boolean(linkId), staleTime: 60_000 });
}

export function useLayout(layoutId: string | null | undefined) {
  const api = useApi();
  return useQuery({ queryKey: posKeys.layout(layoutId ?? ""), queryFn: () => getLayout(api, layoutId!), enabled: Boolean(layoutId), staleTime: 10 * 60_000 });
}

export type FloorData = { snapshot: FloorSnapshot; receivedAt: number };

export function useFloor(outletId: string | null) {
  const api = useApi();
  return useQuery<FloorData>({
    queryKey: posKeys.floor(outletId ?? ""),
    queryFn: async () => ({ snapshot: await getFloor(api, outletId!), receivedAt: Date.now() }),
    enabled: Boolean(outletId),
    staleTime: 5_000,
    refetchInterval: 60_000,
  });
}

export function useOpenOrders(outletId: string | null) {
  const api = useApi();
  return useQuery({ queryKey: posKeys.orders(outletId ?? ""), queryFn: () => listOpenOrders(api, outletId!), enabled: Boolean(outletId), staleTime: 5_000, refetchInterval: 60_000 });
}

/**
 * Lines this station has added that the register has not answered for yet, per order. Every snapshot put on screen
 * keeps them (after the register's lines), so a reply to an earlier add, or a refetch, never takes a tap's line, and
 * the count on its tile, away again while its own add is still on the wire. A tap of the same item as a line already
 * on the order (`into`) raises that line's quantity on screen instead, as the register will.
 */
type PendingLine = { line: SnapshotLine; into: string | null };
const pendingLines = new Map<string, Map<string, PendingLine>>();

export function holdPendingLine(orderId: string, line: SnapshotLine, into: string | null = null) {
  const lines = pendingLines.get(orderId) ?? new Map<string, PendingLine>();
  lines.set(line.id, { line, into });
  pendingLines.set(orderId, lines);
}

export function releasePendingLine(orderId: string, lineId: string) {
  const lines = pendingLines.get(orderId);
  lines?.delete(lineId);
  if (lines && lines.size === 0) pendingLines.delete(orderId);
}

/** A tap's add is over without a line (refused, or its approval declined): its line, or what it raised, leaves the screen. */
export function dropPendingLine(qc: QueryClient, orderId: string, lineId: string) {
  releasePendingLine(orderId, lineId);
  qc.setQueryData<OrderSnapshot>(posKeys.order(orderId), (s) => (s ? withPendingLines({ ...s, lines: s.lines.filter((l) => l.id !== lineId) }) : s));
}

/** The snapshot with this station's adds on the wire. Lines it raised before are taken back first, so it never raises twice. */
export function withPendingLines(snapshot: OrderSnapshot): OrderSnapshot {
  const pending = pendingLines.get(snapshot.id);
  const raisedBefore = snapshot.lines.some((l) => l.unraised);
  if (!pending?.size && !raisedBefore) return snapshot;
  const lines = raisedBefore ? snapshot.lines.map((l) => l.unraised ?? l) : [...snapshot.lines];
  const known = new Set(lines.flatMap((l) => [l.id, ...(l.merged_line_ids ?? [])]));
  for (const { line, into } of pending?.values() ?? []) {
    // The register's own line for this tap is already here, or a line lists the tap as merged into it: nothing to add.
    if (known.has(line.id)) continue;
    const i = into ? lines.findIndex((l) => l.id === into && (l.status === "pending" || l.status === "held")) : -1;
    const target = lines[i];
    if (!target) {
      lines.push(line);
      continue;
    }
    // The register lists on the line each tap it merged into it: that tap is already in its quantity. Any other snapshot
    // (another till's change, a refetch before the add lands) does not have it yet.
    if (target.merged_line_ids?.includes(line.id)) continue;
    lines[i] = { ...target, quantity: target.quantity + line.quantity, optimistic: true, unraised: target.unraised ?? target };
  }
  return { ...snapshot, lines };
}

/** The newer of two snapshots of one order: a read answered after a write it started before must not undo it on screen. */
function newer(cached: OrderSnapshot | undefined, fresh: OrderSnapshot): OrderSnapshot {
  return cached && cached.id === fresh.id && cached.version > fresh.version ? cached : fresh;
}

export function useOrder(orderId: string | null) {
  const api = useApi();
  const qc = useQueryClient();
  return useQuery<OrderSnapshot>({
    queryKey: posKeys.order(orderId ?? ""),
    queryFn: async () => withPendingLines(newer(qc.getQueryData<OrderSnapshot>(posKeys.order(orderId!)), await getOrder(api, orderId!))),
    enabled: Boolean(orderId),
    staleTime: 5_000,
  });
}

/** Terminal payments of an order. The event stream refreshes it; no polling. */
export function usePaymentIntents(orderId: string) {
  const api = useApi();
  return useQuery({ queryKey: posKeys.paymentIntents(orderId), queryFn: () => listPaymentIntents(api, orderId), staleTime: 60_000 });
}

export function useManualRules() {
  const api = useApi();
  return useQuery({ queryKey: posKeys.rules, queryFn: () => listManualRules(api), staleTime: 5 * 60_000 });
}

export function useVoidReasons() {
  const api = useApi();
  return useQuery({ queryKey: posKeys.voidReasons, queryFn: () => listVoidReasons(api), staleTime: 10 * 60_000, select: (rs) => rs.filter((r) => !r.archived) });
}

/** After products were marked sold out: the POS menu and the outlet's stock read again (the guest menu follows on its stream). */
export function refreshStock(qc: QueryClient, outletId: string) {
  void qc.invalidateQueries({ queryKey: ["pos", "menu"] });
  void qc.invalidateQueries({ queryKey: ["pos", "stock", outletId] });
}

/** Put a register snapshot into the cache (after a mutation) and refresh the views that summarise it. */
export function applySnapshot(qc: QueryClient, snapshot: OrderSnapshot) {
  qc.setQueryData<OrderSnapshot>(posKeys.order(snapshot.id), (cached) => withPendingLines(newer(cached, snapshot)));
  void qc.invalidateQueries({ queryKey: posKeys.floor(snapshot.outlet_id) });
  void qc.invalidateQueries({ queryKey: posKeys.orders(snapshot.outlet_id) });
}

export function useApplySnapshot() {
  const qc = useQueryClient();
  return (snapshot: OrderSnapshot) => applySnapshot(qc, snapshot);
}

/* ---- v0.6/v0.7/v0.8 reads: bills, shifts, printing, Scan to Order ------------------ */

export function useTenderTypes(outletId: string | null) {
  const api = useApi();
  return useQuery({ queryKey: posKeys.tenderTypes(outletId ?? ""), queryFn: () => listTenderTypes(api, outletId), enabled: Boolean(outletId), staleTime: 10 * 60_000 });
}

export function useTodaysOrders(outletId: string | null, enabled = true) {
  const api = useApi();
  // The register's business day (it rolls over at the outlet's cutoff, not at midnight), from the floor snapshot.
  const date = useFloor(outletId).data?.snapshot.business_date ?? "";
  return useQuery({ queryKey: posKeys.todaysOrders(outletId ?? "", date), queryFn: () => listTodaysOrders(api, outletId!, date), enabled: Boolean(outletId) && enabled && date !== "", staleTime: 10_000 });
}

export function useOrderRefunds(orderId: string | null, enabled = true) {
  const api = useApi();
  return useQuery({ queryKey: posKeys.refunds(orderId ?? ""), queryFn: () => listRefunds(api, orderId!), enabled: Boolean(orderId) && enabled, staleTime: 10_000 });
}

export function useShifts(outletId: string | null, status: "open" | "closed") {
  const api = useApi();
  // Read again when the iPad comes back to the screen: a shift opened or closed at another station shows then (review 4 U6).
  return useQuery({ queryKey: posKeys.shifts(outletId ?? "", status), queryFn: () => listShifts(api, outletId!, { status }), enabled: Boolean(outletId), staleTime: 10_000, refetchOnWindowFocus: true });
}

/**
 * A shift the register just opened or closed, from its reply, in the lists the shift screen reads (review 4 U6). Reads on
 * the wire from before are cancelled first, so an older list cannot land on top; a read that fails afterwards (a busy
 * register) leaves this answer showing rather than the list from before the open. The lists are read again after.
 */
export async function putShift(qc: QueryClient, outletId: string, shift: Shift) {
  await qc.cancelQueries({ queryKey: ["pos", "shifts", outletId] });
  const without = (list: Shift[] | undefined) => (list ?? []).filter((s) => s.id !== shift.id);
  qc.setQueryData<Shift[]>(posKeys.shifts(outletId, "open"), (list) => (shift.status === "open" ? [...without(list), shift] : without(list)));
  qc.setQueryData<Shift[]>(posKeys.shifts(outletId, "closed"), (list) => (shift.status === "open" ? without(list) : [...without(list), shift]));
  void qc.invalidateQueries({ queryKey: ["pos", "shifts", outletId] });
  // The Z-report figures from before the shift opened or closed are wrong now (the float of the other drawer alone,
  // review 5 W5): they go at once, and the report shows as loading until the register answers.
  void qc.resetQueries({ queryKey: ["pos", "z-report", outletId] });
}

export function useZReport(outletId: string | null, stationId: string | null, businessDate: string | null, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: posKeys.zReport(outletId ?? "", stationId, businessDate),
    queryFn: () => getZReport(api, outletId!, { ...(stationId ? { station_id: stationId } : {}), ...(businessDate ? { business_date: businessDate } : {}) }),
    enabled: Boolean(outletId) && enabled,
    staleTime: 5_000,
  });
}

/** The register's most tickets in one answer: enough to find what became of a ticket that was late. */
const RECENT_TICKETS = 500;

/**
 * The outlet's late tickets and the one record of what became of them (lib/late-tickets). The record lives in this
 * query's data, so every screen shares it and a read that is dropped changes nothing. Polls every 10 s while a late
 * ticket is not known to have printed; otherwise waits for `job` stream events.
 */
function useLateTickets<T>(outletId: string | null, select: (d: LateTickets) => T) {
  const api = useApi();
  const qc = useQueryClient();
  const queryKey = posKeys.lateJobs(outletId ?? "");
  return useQuery({
    queryKey,
    queryFn: async (): Promise<LateTickets> => {
      const late = await listPrintJobs(api, outletId!, { late: true });
      const prev = qc.getQueryData<LateTickets>(queryKey);
      const recent = leftLateList(prev, late).length ? await listPrintJobs(api, outletId!, { limit: RECENT_TICKETS }).catch(() => null) : [];
      return nextLateTickets(prev, late, recent, Date.now());
    },
    enabled: Boolean(outletId),
    staleTime: 3_000,
    refetchInterval: (q) => ((q.state.data?.open.length ?? 0) > 0 ? 10_000 : 30_000),
    select,
  });
}

const lateList = (d: LateTickets) => d.jobs;
const latePrintedAt = (d: LateTickets) => d.recoveredAt;

/** Jobs not printed within 10 s. */
export const useLateJobs = (outletId: string | null) => useLateTickets(outletId, lateList);

/** When the last late ticket printed, wherever it was moved to; null while one has not, or when one never will. */
export const useLatePrintedAt = (outletId: string | null) => useLateTickets(outletId, latePrintedAt).data ?? null;

export function useOrderPrintJobs(outletId: string | null, orderId: string | null, enabled = true) {
  const api = useApi();
  return useQuery({ queryKey: posKeys.orderJobs(outletId ?? "", orderId ?? ""), queryFn: () => listPrintJobs(api, outletId!, { order_id: orderId! }), enabled: Boolean(outletId && orderId) && enabled, staleTime: 5_000 });
}

/** Lines of the order whose kitchen display tickets are all bumped (ready). Empty when the outlet has no display. */
export function useReadyLineIds(outletId: string | null, orderId: string | null, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: posKeys.kitchenTickets(orderId ?? ""),
    queryFn: () => listKitchenTickets(api, outletId!, { order_id: orderId! }),
    enabled: Boolean(outletId && orderId) && enabled,
    staleTime: 5_000,
    select: (page) => {
      const byLine = new Map<string, boolean>();
      for (const t of page.data) {
        if (t.status === "cancelled") continue;
        for (const l of t.lines) byLine.set(l.order_line_id, (byLine.get(l.order_line_id) ?? true) && t.status === "ready");
      }
      return new Set([...byLine].filter(([, ready]) => ready).map(([id]) => id));
    },
  });
}

/** Lines of the order on a kitchen display ticket still on the board (not bumped). The same read as the ready marks. */
export function useOpenTicketLineIds(outletId: string | null, orderId: string | null, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: posKeys.kitchenTickets(orderId ?? ""),
    queryFn: () => listKitchenTickets(api, outletId!, { order_id: orderId! }),
    enabled: Boolean(outletId && orderId) && enabled,
    staleTime: 5_000,
    select: (page) => onOpenTicket(page.data),
  });
}

/** The outlet's tickets still on the kitchen display (every destination): the floor's late courses are read from these alone. */
export function useBoardTickets(outletId: string | null, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: posKeys.boardTickets(outletId ?? ""),
    queryFn: () => listKitchenTickets(api, outletId!),
    enabled: Boolean(outletId) && enabled,
    staleTime: 5_000,
    refetchInterval: 60_000,
    select: (page) => page.data,
  });
}

/**
 * The register's clock, as the floor's elapsed times read it: the floor read's `as_of` plus the time since this
 * device received it, ticking every `intervalMs`. An iPad whose own clock is wrong still marks a late course right.
 */
export function useRegisterNow(outletId: string | null, intervalMs = 5_000): number {
  // No outlet: no floor read, and the device's own clock.
  const floor = useFloor(outletId);
  const now = useNow(intervalMs);
  const data = floor.data;
  return now + (data ? registerOffset(data.snapshot.as_of, data.receivedAt) : 0);
}

/**
 * The order's courses that read Late (`lateCourseNos`): judged only while the order has a sent course, on the register's
 * clock (`useRegisterNow`) against the kitchen's late minutes. Undefined while there is nothing to judge, and then the
 * floor and the merchant are not read at all: an order screen with courses off costs what it did before courses.
 */
export function useLateCourses(outletId: string, orderId: string, snap: OrderSnapshot | undefined): ReadonlySet<number> | undefined {
  // Judged on a line sent and not ready, not on the course's state: a course with a new line added reads "unsent".
  // With none (courses off, or nothing sent yet) nothing is read: no floor observer, no merchant read.
  const sentCourse = readsLate(snap);
  const lateMinutes = useMerchant(sentCourse).data?.settings.kitchen_late_minutes;
  const openTicketLines = useOpenTicketLineIds(outletId, orderId, sentCourse);
  const registerNow = useRegisterNow(sentCourse ? outletId : null);
  return useMemo(() => (snap && sentCourse && lateMinutes != null && openTicketLines.data ? lateCourseNos(snap, openTicketLines.data, registerNow, lateMinutes) : undefined), [snap, sentCourse, lateMinutes, openTicketLines.data, registerNow]);
}

export function useRecentPrintJobs(outletId: string | null, enabled = true) {
  const api = useApi();
  return useQuery({ queryKey: posKeys.recentJobs(outletId ?? ""), queryFn: () => listPrintJobs(api, outletId!, { limit: 40 }), enabled: Boolean(outletId) && enabled, staleTime: 5_000 });
}

export function usePrinters(outletId: string | null) {
  const api = useApi();
  return useQuery({ queryKey: posKeys.printers(outletId ?? ""), queryFn: () => listPrinters(api, outletId!), enabled: Boolean(outletId), staleTime: 5 * 60_000 });
}

export function useRelays(outletId: string | null, enabled = true) {
  const api = useApi();
  return useQuery({ queryKey: posKeys.relays(outletId ?? ""), queryFn: () => listRelays(api, outletId!), enabled: Boolean(outletId) && enabled, staleTime: 15_000, refetchInterval: 60_000 });
}

export function usePendingRounds(outletId: string | null) {
  const api = useApi();
  return useQuery({ queryKey: posKeys.rounds(outletId ?? ""), queryFn: () => listPendingRounds(api, outletId!), enabled: Boolean(outletId), staleTime: 5_000, refetchInterval: 60_000 });
}

export function useOpenServiceRequests(outletId: string | null) {
  const api = useApi();
  return useQuery({ queryKey: posKeys.requests(outletId ?? ""), queryFn: () => listOpenServiceRequests(api, outletId!), enabled: Boolean(outletId), staleTime: 5_000, refetchInterval: 60_000 });
}

/**
 * The lock screen's open requests (station token). Every 10 s while the screen is shown; none while the page is hidden.
 * Nothing is kept once the screen goes (gcTime 0), so a re-lock never shows a call answered while signed in, and a failed
 * poll is not retried before the next one: `isError` is the latest poll's.
 */
export function useWaitingServiceRequests(outletId: string) {
  const api = useApi();
  return useQuery({ queryKey: posKeys.waitingRequests(outletId), queryFn: () => listWaitingServiceRequests(api), staleTime: 5_000, gcTime: 0, retry: false, refetchInterval: 10_000 });
}

export function useStock(outletId: string | null, enabled = true) {
  const api = useApi();
  return useQuery({ queryKey: posKeys.stock(outletId ?? ""), queryFn: () => listStock(api, outletId!), enabled: Boolean(outletId) && enabled, staleTime: 10_000 });
}

/**
 * A bill refunded in full by items can still hold its tip (the register keeps it partly refunded with nothing of the
 * bill left). How much tip is left to give back is the register's whole-bill quote, never a sum made here; null when
 * there is none or the register does not give tips back.
 */
export function useTipLeft(check: CheckSnapshot | null) {
  const api = useApi();
  const holding = Boolean(check && check.status === "partially_refunded" && check.refunded_total >= check.totals.total && check.payments.some((p) => p.status === "recorded" && p.tip_cents > 0));
  return useQuery({
    queryKey: posKeys.tipLeft(check?.id ?? "", check?.refunded_total ?? 0),
    enabled: holding,
    retry: false,
    queryFn: async () => {
      try {
        const q = await quoteRefund(api, check!.id, { kind: "full" });
        return q.tip && q.tip > 0 ? q.tip : null;
      } catch {
        // Nothing left to refund: no tip is waiting either.
        return null;
      }
    },
  });
}
