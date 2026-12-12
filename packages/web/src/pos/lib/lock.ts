"use client";

import { endSession } from "../api/register";
import { noteLocked } from "../hooks/useApi";
import { locksAfterOrder, orderLeft } from "./auto-lock";
import type { PosApi } from "../api/client";
import { useNavStore } from "../state/nav";
import { useSessionStore } from "../state/session";
import { useStationStore } from "../state/station";
import { useUiStore } from "../state/ui";

/**
 * Lock the station at once, then end the PIN session on the register with its own token, so a session left behind
 * opens nothing and nothing in the background keeps using it. Every lock goes through here: Lock, Switch user,
 * Sign out and the inactivity timer.
 */
export function lockStation(api: PosApi, note: string | null): Promise<void> {
  const token = useSessionStore.getState().token;
  if (token) noteLocked(token);
  useSessionStore.getState().lock(note);
  useUiStore.getState().clearForLock();
  if (!token) return Promise.resolve();
  // Reads still on the wire with this session are cancelled and its writes waited for, so none reaches the register
  // after the session ends and comes back 401. The register may already have ended it (expired, or ended on another
  // device); the station is locked either way.
  const ofSession = (r: Request) => r.headers.get("authorization") === `Bearer ${token}`;
  return (api.requests?.drain(ofSession) ?? Promise.resolve()).then(() => endSession(api, token)).catch(() => undefined);
}

/**
 * A station set to "After each order" locks once the order is sent, paid or left with nothing unsent (lib/auto-lock.ts),
 * never while a card payment waits on the terminal, and only once: a paid order left for the floor is both.
 */
export function lockAfterOrder(api: PosApi, event: Parameters<typeof locksAfterOrder>[1], order: Parameters<typeof locksAfterOrder>[2]): void {
  if (!useSessionStore.getState().token || useUiStore.getState().terminalWaiting) return;
  if (locksAfterOrder(useStationStore.getState().station?.auto_lock_seconds, event, order)) void lockStation(api, null);
}

/** Every way off an order (its back, a top tab, Bill or Pay to the floor) is one move on the nav store: "left" is checked there. */
export function lockOnLeavingOrders(api: PosApi, order: (orderId: string) => Parameters<typeof locksAfterOrder>[2]): () => void {
  return useNavStore.subscribe((now, before) => {
    const left = orderLeft(before.screen, now.screen);
    if (left) lockAfterOrder(api, "left", order(left));
  });
}
