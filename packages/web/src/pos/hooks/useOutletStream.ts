"use client";

import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { POS_API_URL } from "../api/client";
import { listEvents } from "../api/register";
import type { CompiledMenu, OrderSnapshot, OutletEvent } from "../api/types";
import { OutletStream } from "../events/stream";
import { ticketEventReads } from "../lib/courses";
import { useNavStore } from "../state/nav";
import { useSessionStore } from "../state/session";
import { useStationStore } from "../state/station";
import { useConnectionStore, useUiStore } from "../state/ui";
import { posKeys } from "./queries";
import { currentToken, posApi } from "./useApi";

const ORDER_TYPES = new Set(["order", "order_line"]);
const FLOOR_KINDS = new Set(["table", "area"]);
const MENU_KINDS = new Set(["product", "menu", "modifier_group", "stock", "availability_rule", "channel_link"]);
const ORDER_PREFIXES = ["order.", "line.", "adjustment.", "payment.", "check.", "refund.", "invoice.", "receipt."];

/** A merchant's own event on the outlet's stream: what this station reads again. */
export function onMerchantEvent(qc: QueryClient, e: Pick<OutletEvent, "type" | "aggregate">) {
  if (e.aggregate.kind !== "merchant") return;
  // The course names changed (turned on, renamed or off): an order's courses and their names change with no new
  // order version, so the orders on screen are read again.
  if (e.type === "menu.updated") void qc.invalidateQueries({ queryKey: ["pos", "order"] });
  // A settings save (the kitchen's late minutes, tips, cash): the settings are kept ten minutes, so they are read again.
  if (e.type === "merchant.settings_updated") void qc.invalidateQueries({ queryKey: posKeys.merchant });
}

/**
 * Shift and business-day events in a batch: the shifts and Z-reports are read again, and so is the floor, whose day to
 * close an opened shift or a close moves (the panel would otherwise show the night closed until the next poll).
 */
export function onDayEvents(qc: QueryClient, outletId: string, events: Pick<OutletEvent, "type" | "aggregate">[]) {
  if (!events.some((e) => e.type.startsWith("shift.") || e.type.startsWith("business_day.") || e.aggregate.kind === "shift")) return;
  void qc.invalidateQueries({ queryKey: ["pos", "shifts", outletId] });
  void qc.invalidateQueries({ queryKey: ["pos", "z-report", outletId] });
  void qc.invalidateQueries({ queryKey: posKeys.floor(outletId) });
}

/**
 * The outlet event store: one SSE stream per station that patches
 * TanStack Query caches. Orders you have open are refetched; the floor and the
 * orders list refresh; a one-line note says when another station changed the
 * order on screen.
 */
export function useOutletStream(outletId: string | null, enabled: boolean, stationNames: Map<string, string>) {
  const qc = useQueryClient();
  const names = useRef(stationNames);
  names.current = stationNames;

  useEffect(() => {
    if (!outletId || !enabled) return;
    const api = posApi();
    const myStation = useStationStore.getState().station?.id ?? null;

    /** The merchant has courses: a menu this station read lists them. */
    const coursesOn = () => qc.getQueriesData<CompiledMenu>({ queryKey: ["pos", "menu"] }).some(([, m]) => (m?.courses?.length ?? 0) > 0);

    const apply = (events: OutletEvent[]) => {
      const touchedOrders = new Map<string, OutletEvent>();
      let floor = false;
      let menu = false;
      let layout = false;
      let now = false;
      let printing = false;
      for (const e of events) {
        const kind = e.aggregate.kind;
        if (ORDER_TYPES.has(kind) || ORDER_PREFIXES.some((p) => e.type.startsWith(p))) {
          touchedOrders.set(e.aggregate.id, e);
          floor = true;
          if (e.type.startsWith("refund.")) void qc.invalidateQueries({ queryKey: posKeys.refunds(e.aggregate.id) });
          // A terminal's answer comes from the worker, not this iPad: the waiting pay screen reads it from here.
          if (e.type.startsWith("payment_intent.") || e.type.startsWith("payment.void")) void qc.invalidateQueries({ queryKey: posKeys.paymentIntents(e.aggregate.id) });
        } else if (FLOOR_KINDS.has(kind)) floor = true;
        else if (MENU_KINDS.has(kind) || e.type.startsWith("stock.") || e.type.startsWith("product.") || e.type.startsWith("menu.")) {
          menu = true;
          if (e.type.startsWith("stock.")) void qc.invalidateQueries({ queryKey: posKeys.stock(outletId) });
          onMerchantEvent(qc, e);
        } else if (kind === "merchant") onMerchantEvent(qc, e);
        else if (kind === "layout") layout = true;
        else if (kind === "station") void qc.invalidateQueries({ queryKey: posKeys.stations(outletId) });
        if (e.type.startsWith("round.") || e.type.startsWith("service_request.") || e.type.startsWith("guest_session.")) {
          now = true;
          floor = true;
          if (e.type.startsWith("round.")) {
            const orderId = (e.payload as { order_id?: string } | undefined)?.order_id;
            if (orderId) touchedOrders.set(orderId, { ...e, aggregate: { kind: "order", id: orderId, version: Number.MAX_SAFE_INTEGER } });
          }
        }
        if (e.type.startsWith("print_job.") || kind === "print_job" || kind === "relay" || kind === "printer") printing = true;
        // A bump or recall on the kitchen display changes the ready marks of that order's lines.
        if (e.type.startsWith("kitchen_ticket.")) {
          const orderId = (e.payload as { order_id?: string } | undefined)?.order_id;
          if (orderId) void qc.invalidateQueries({ queryKey: posKeys.kitchenTickets(orderId) });
          // With courses, a bump or recall moves a course between sent and ready without a new order version: an order on
          // screen with courses, and the floor's open tickets (its late courses), are read again (`ticketEventReads`).
          // Without courses, and for a takeaway or an order with no course line, nothing more is read than before.
          const reads = ticketEventReads(orderId ? qc.getQueryData<OrderSnapshot>(posKeys.order(orderId)) : undefined, coursesOn());
          if (orderId && reads.order) void qc.invalidateQueries({ queryKey: posKeys.order(orderId) });
          if (reads.board) void qc.invalidateQueries({ queryKey: posKeys.boardTickets(outletId) });
        }
      }
      const openId = (() => {
        const s = useNavStore.getState().screen;
        return s.kind === "order" ? s.orderId : null;
      })();
      const me = useSessionStore.getState().staff?.id ?? null;
      for (const [orderId, e] of touchedOrders) {
        const cached = qc.getQueryData<OrderSnapshot>(posKeys.order(orderId));
        const fromUs = e.actor.station_id === myStation || (me !== null && e.actor.principal_id === me);
        if (cached && (!fromUs || e.aggregate.version > cached.version)) {
          void qc.invalidateQueries({ queryKey: posKeys.order(orderId) });
          if (orderId === openId && !fromUs && e.aggregate.version > cached.version) {
            const from = e.actor.station_id ? (names.current.get(e.actor.station_id) ?? "another station") : e.actor.principal_type === "guest" ? "a QR order" : (e.actor.name ?? "another station");
            useUiStore.getState().notify({ text: `Updated from ${from}`, tone: "info", orderId }, 5000);
          }
        }
      }
      if (floor) {
        void qc.invalidateQueries({ queryKey: posKeys.floor(outletId) });
        void qc.invalidateQueries({ queryKey: posKeys.orders(outletId) });
        void qc.invalidateQueries({ queryKey: ["pos", "orders-today", outletId] });
      }
      if (menu) void qc.invalidateQueries({ queryKey: ["pos", "menu"] });
      if (layout) void qc.invalidateQueries({ queryKey: ["pos", "layout"] });
      if (now) {
        void qc.invalidateQueries({ queryKey: posKeys.rounds(outletId) });
        void qc.invalidateQueries({ queryKey: posKeys.requests(outletId) });
      }
      if (printing) void qc.invalidateQueries({ queryKey: ["pos", "print-jobs", outletId] });
      onDayEvents(qc, outletId, events);
    };

    const stream = new OutletStream({
      baseUrl: POS_API_URL,
      path: `/v1/outlets/${outletId}/stream`,
      getToken: currentToken,
      fetchEvents: (after) => listEvents(api, outletId, after),
      onEvents: apply,
      onStatus: (status, asOf) => useConnectionStore.getState().set(status, asOf),
      onConnected: (first) => {
        // Anything that happened while we were away: the views refresh from the register.
        if (!first) {
          void qc.invalidateQueries({ queryKey: posKeys.floor(outletId) });
          void qc.invalidateQueries({ queryKey: posKeys.orders(outletId) });
          void qc.invalidateQueries({ queryKey: ["pos", "orders-today", outletId] });
          void qc.invalidateQueries({ queryKey: ["pos", "order"] });
          void qc.invalidateQueries({ queryKey: ["pos", "payment-intents"] });
          void qc.invalidateQueries({ queryKey: ["pos", "print-jobs", outletId] });
          void qc.invalidateQueries({ queryKey: posKeys.rounds(outletId) });
          void qc.invalidateQueries({ queryKey: posKeys.requests(outletId) });
          void qc.invalidateQueries({ queryKey: ["pos", "shifts", outletId] });
          void qc.invalidateQueries({ queryKey: ["pos", "z-report", outletId] });
        }
      },
      // Print jobs do not go through the event log's sequence; the relay's status changes arrive as `job` events.
      onJob: () => void qc.invalidateQueries({ queryKey: ["pos", "print-jobs", outletId] }),
    });
    stream.start();
    return () => stream.stop();
  }, [outletId, enabled, qc]);
}
