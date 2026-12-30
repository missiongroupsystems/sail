"use client";

import { Button, InlineError, LocaleProvider } from "@sail/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef } from "react";
import { idempotencyKey, toApiError } from "@/lib/api";
import { merchantLocale } from "@/lib/locale";
import { openOrder } from "../api/register";
import type { OrderSnapshot } from "../api/types";
import { posKeys, useApplySnapshot, useChannelLink, useFloor, useLayout, useMenu, useMerchant, useOutlet, useStations } from "../hooks/queries";
import { useApi } from "../hooks/useApi";
import { useCustomerDisplay } from "../hooks/useCustomerDisplay";
import { useOutletStream } from "../hooks/useOutletStream";
import { idleWarns } from "../lib/auto-lock";
import { useStationIdleLock, useWakeLock } from "../lib/device";
import { lockOnLeavingOrders, lockStation } from "../lib/lock";
import { layoutFromMenu, reconcileLayout } from "../lib/menu";
import { useThemeScheduler } from "../lib/theme";
import { useNavStore } from "../state/nav";
import { useSessionStore } from "../state/session";
import { useStationStore } from "../state/station";
import { useConnectionStore, useThemeStore, useUiStore } from "../state/ui";
import { BillScreen } from "../screens/BillScreen";
import { FloorScreen } from "../screens/FloorScreen";
import { OrderScreen } from "../screens/OrderScreen";
import { OrdersScreen } from "../screens/OrdersScreen";
import { PayScreen } from "../screens/PayScreen";
import { ShiftScreen } from "../screens/ShiftScreen";
import { IdleOverlay } from "./IdleOverlay";
import { NoticeHost } from "./NoticeHost";
import { OverrideSheet } from "./OverrideSheet";
import { PosProvider, type PosContextValue } from "./PosContext";

/** Signed in: every figure on the station follows the merchant's currency, locale and zone, so the shell waits for them. */
export function PosShell() {
  const merchant = useMerchant();
  if (!merchant.data) {
    return (
      <main className="flex h-dvh w-full flex-col items-center justify-center gap-4 bg-bg px-8">
        {merchant.error ? (
          <>
            <InlineError error={merchant.error} />
            <Button variant="primary" size="lg" onPress={() => void merchant.refetch()}>
              Try again
            </Button>
          </>
        ) : null}
      </main>
    );
  }
  return (
    <LocaleProvider settings={merchantLocale(merchant.data.settings)}>
      <SignedInShell />
    </LocaleProvider>
  );
}

/** The signed-in frame: reference data, the event store, theme schedule, wake lock and auto-lock around the current screen. */
function SignedInShell() {
  const api = useApi();
  const station = useStationStore((s) => s.station)!;
  const staff = useSessionStore((s) => s.staff)!;
  const expiresInSeconds = useSessionStore((s) => s.expiresInSeconds);
  const screen = useNavStore((s) => s.screen);
  const status = useConnectionStore((s) => s.status);
  const applySnapshot = useApplySnapshot();

  const outlet = useOutlet(station.outlet_id);
  const link = useChannelLink(station.outlet_id, station.brand_id);
  const menu = useMenu(link.data?.id);
  const layout = useLayout(station.layout_id);
  const floor = useFloor(station.outlet_id);
  const stations = useStations(station.outlet_id);

  const stationNames = useMemo(() => new Map((stations.data ?? []).map((s) => [s.id, s.name])), [stations.data]);
  const tablesById = useMemo(() => new Map((floor.data?.snapshot.tables ?? []).map((t) => [t.id, t])), [floor.data]);

  // A station is on its outlet's brand (an iPad paired before that rule may still hold a station without one, and an
  // outlet with no orders can change brand). The stations list, refreshed by the outlet's stream, brings the brand here
  // without a new sign-in.
  // Its Lock after comes the same way, so a change in Settings reaches a station already signed in.
  const fresh = stations.data?.find((s) => s.id === station.id);
  const freshBrand = fresh?.brand_id || station.brand_id;
  const freshLock = fresh ? fresh.auto_lock_seconds : station.auto_lock_seconds;
  // Its buttons too: a manager's first save of them on another device gives the station a layout of its own.
  const freshLayout = fresh ? fresh.layout_id : station.layout_id;
  useEffect(() => {
    if (freshBrand !== station.brand_id || freshLock !== station.auto_lock_seconds || freshLayout !== station.layout_id) useStationStore.getState().updateStation({ ...station, brand_id: freshBrand, auto_lock_seconds: freshLock, layout_id: freshLayout });
  }, [freshBrand, freshLock, freshLayout, station]);

  useOutletStream(station.outlet_id, true, stationNames);
  useCustomerDisplay(stations.data, station.id);
  // The outlet's schedule is kept on the station, so the lock screen (which cannot read the outlet) follows it too.
  const keptServiceFrom = useThemeStore((s) => s.serviceFrom);
  const serviceFrom = outlet.data ? outlet.data.service_theme_from : keptServiceFrom;
  useEffect(() => {
    if (outlet.data && outlet.data.service_theme_from !== keptServiceFrom) useThemeStore.getState().setServiceFrom(outlet.data.service_theme_from);
  }, [outlet.data, keptServiceFrom]);
  useThemeScheduler(serviceFrom);
  useWakeLock(true);
  // The timer follows the person's own input; locking ends the session on the register too, so background reads stop using it.
  // The station's own timer, when shorter than the register's limit, locks first. A guest at the card terminal is not
  // idle: the timer waits for the terminal's answer and starts afresh after it, bounded by the register's limit.
  const terminalWaiting = useUiStore((s) => s.terminalWaiting);
  const idle = useStationIdleLock(terminalWaiting, station.auto_lock_seconds, expiresInSeconds, () => void lockStation(api, "Locked after inactivity. Sign in to continue."));

  // "After each order": leaving an order by any way, with the order as this station has it (its unsent lines too).
  const qc = useQueryClient();
  useEffect(() => lockOnLeavingOrders(api, (id) => qc.getQueryData<OrderSnapshot>(posKeys.order(id))), [api, qc]);

  // A counter station opens on a new takeaway order, once per sign-in.
  const homed = useRef(false);
  useEffect(() => {
    if (homed.current || station.home !== "takeaway" || screen.kind !== "floor") return;
    homed.current = true;
    void (async () => {
      try {
        const orderId = idempotencyKey();
        const res = await openOrder(api, { order_id: orderId, order_type: "takeaway" }, { key: orderId });
        applySnapshot(res.data);
        useNavStore.getState().openOrder(res.data.id, "orders");
      } catch (e) {
        // The station still opens, on Orders, with the register's reason in one line.
        const err = toApiError(e);
        useUiStore.getState().notify({ text: `Could not open a takeaway order: ${err.message}`, remedy: err.remedy ?? "Tap New order to try again.", tone: "alert" }, 8000);
        useNavStore.getState().go({ kind: "orders" });
      }
    })();
  }, [api, applySnapshot, screen.kind, station.home]);

  const value: PosContextValue = useMemo(
    () => ({
      station,
      staff,
      outlet: outlet.data ?? null,
      menu: menu.data,
      // The saved buttons follow the live menu: a product added later gets a button, an archived one loses its own.
      layout: menu.data ? (layout.data ? reconcileLayout(layout.data, menu.data) : !station.layout_id ? layoutFromMenu(menu.data) : undefined) : layout.data,
      floor: floor.data?.snapshot,
      tablesById,
      stationNames,
      offline: status !== "online",
    }),
    [station, staff, outlet.data, menu.data, layout.data, floor.data, tablesById, stationNames, status],
  );

  return (
    <PosProvider value={value}>
      <div className="flex h-dvh w-full flex-col overflow-hidden bg-bg text-ink">
        {screen.kind === "floor" ? <FloorScreen /> : screen.kind === "orders" ? <OrdersScreen /> : screen.kind === "shift" ? <ShiftScreen /> : screen.kind === "bill" ? <BillScreen orderId={screen.orderId} /> : screen.kind === "pay" ? <PayScreen key={screen.checkId} orderId={screen.orderId} checkId={screen.checkId} /> : <OrderScreen orderId={screen.orderId} />}
      </div>
      <NoticeHost />
      <OverrideSheet />
      {idle.warning && idleWarns(idle.seconds) ? <IdleOverlay secondsLeft={idle.secondsLeft} onTouch={idle.touch} /> : null}
    </PosProvider>
  );
}
