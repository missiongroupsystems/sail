import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import type { OrderSnapshot, Staff, Station } from "../api/types";
import { posApi } from "../hooks/useApi";
import { useNavStore } from "../state/nav";
import { useSessionStore } from "../state/session";
import { useStationStore } from "../state/station";
import { useUiStore } from "../state/ui";
import { lockAfterOrder, lockOnLeavingOrders, noteOrderWorked } from "./lock";

/**
 * "After each order" checks every way off an order in one place, the nav store: the order's own back, a top tab
 * (Floor, Orders, Shift) from the order, its bill or its pay screen. Moving between the order's own screens, an order
 * with a line unsent and a card payment on the terminal keep the station open.
 */

globalThis.fetch = (async () => new Response(JSON.stringify({ data: { ended: true }, events: [], warnings: [] }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;

const ORDER = "order-1";
const sent = { lines: [{ status: "fired" }], checks: [{ status: "open", paid_total: 0, balance: 1200 }] } as unknown as OrderSnapshot;
const unsent = { lines: [{ status: "fired" }, { status: "pending" }], checks: [{ status: "open", paid_total: 0, balance: 1200 }] } as unknown as OrderSnapshot;
let order: OrderSnapshot = sent;
const stop = lockOnLeavingOrders(posApi(), () => order);
process.on("exit", stop);

beforeEach(() => {
  order = sent;
  useUiStore.getState().setTerminalWaiting(false);
  useStationStore.getState().setPaired("station-token", { id: "s-1", auto_lock_seconds: 0 } as unknown as Station, "iPad");
  useSessionStore.getState().signIn("pin-token", { id: "staff-1" } as unknown as Staff, 900);
  useNavStore.setState({ screen: { kind: "order", orderId: ORDER, from: "floor" } });
});
const locked = () => useSessionStore.getState().token === null;

test("the order's back locks a station set to After each order", () => {
  useNavStore.getState().back();
  assert.equal(locked(), true);
});

test("a top tab from the order, its bill or its pay screen locks it too", () => {
  for (const at of [{ kind: "order", orderId: ORDER, from: "floor" }, { kind: "bill", orderId: ORDER, from: "floor" }, { kind: "pay", orderId: ORDER, checkId: "c-1", from: "orders", returnTo: "bill" }] as const) {
    for (const tab of ["floor", "orders", "shift"] as const) {
      useSessionStore.getState().signIn("pin-token", { id: "staff-1" } as unknown as Staff, 900);
      useNavStore.setState({ screen: at });
      useNavStore.getState().go({ kind: tab });
      assert.equal(locked(), true, `${at.kind} → ${tab}`);
    }
  }
});

test("moving between the order's own screens keeps the station open", () => {
  useNavStore.getState().openBill(ORDER);
  useNavStore.getState().openPay(ORDER, "c-1");
  useNavStore.getState().back();
  useNavStore.getState().back();
  assert.equal(useNavStore.getState().screen.kind, "order");
  assert.equal(locked(), false);
});

test("a line unsent keeps the station open, whichever way the order is left", () => {
  order = unsent;
  useNavStore.getState().go({ kind: "orders" });
  assert.equal(locked(), false);
});

test("a card payment on the terminal keeps the station open when its order is left", () => {
  useNavStore.setState({ screen: { kind: "pay", orderId: ORDER, checkId: "c-1", from: "floor", returnTo: "order" } });
  useUiStore.getState().setTerminalWaiting(true);
  useNavStore.getState().go({ kind: "floor" });
  assert.equal(locked(), false);
});

test("a station on a timer does not lock on leaving an order", () => {
  useStationStore.getState().setPaired("station-token", { id: "s-1", auto_lock_seconds: 60 } as unknown as Station, "iPad");
  useNavStore.getState().go({ kind: "floor" });
  assert.equal(locked(), false);
});

test("a lock after the order sends the station back to the floor, so the next sign-in is not on the old order", () => {
  const paid = { lines: [{ status: "fired" }], checks: [{ status: "paid", paid_total: 1200, balance: 0 }] } as unknown as OrderSnapshot;
  for (const [event, snap] of [["sent", sent], ["paid", paid]] as const) {
    useSessionStore.getState().signIn("pin-token", { id: "staff-1" } as unknown as Staff, 900);
    useNavStore.setState({ screen: { kind: "order", orderId: ORDER, from: "orders" } });
    lockAfterOrder(posApi(), event, snap);
    assert.equal(locked(), true, event);
    assert.equal(useNavStore.getState().screen.kind, "floor", event);
    // The next person signs in on the floor: going to Orders leaves no order and keeps the station open.
    useSessionStore.getState().signIn("pin-token-2", { id: "staff-2" } as unknown as Staff, 900);
    useNavStore.getState().go({ kind: "orders" });
    assert.equal(locked(), false, event);
  }
});

test("a person signed in (or switched to) on an order already open does not lock by leaving it untouched", () => {
  // Switch user keeps the order on screen; the next person signs in on it.
  useSessionStore.getState().lock(null);
  useSessionStore.getState().signIn("pin-token-2", { id: "staff-2" } as unknown as Staff, 900);
  useNavStore.getState().go({ kind: "floor" });
  assert.equal(locked(), false);
});

test("the person signed in now locks by leaving an order they worked on", () => {
  useSessionStore.getState().lock(null);
  useSessionStore.getState().signIn("pin-token-2", { id: "staff-2" } as unknown as Staff, 900);
  noteOrderWorked(ORDER);
  useNavStore.getState().go({ kind: "orders" });
  assert.equal(locked(), true);
});

test("leaving Pay with a card payment still pending does not lock later either", () => {
  useNavStore.setState({ screen: { kind: "pay", orderId: ORDER, checkId: "c-1", from: "floor", returnTo: "order" } });
  useUiStore.getState().setTerminalWaiting(true);
  useNavStore.getState().go({ kind: "floor" });
  useUiStore.getState().setTerminalWaiting(false);
  useNavStore.getState().go({ kind: "orders" });
  assert.equal(locked(), false);
});
