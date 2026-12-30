"use client";

import { create } from "zustand";
import { useNavStore } from "./nav";
import { useSessionStore } from "./session";
import { createJSONStorage, persist } from "zustand/middleware";
import type { ConnectionStatus } from "@sail/ui";
import type { OverrideSubject, Role } from "../api/types";

/* ---- Theme: Day unless someone on the station chose Service or the schedule -------- */

export type ThemeMode = "auto" | "day" | "service";

/**
 * Version 0 started every station on "auto" without anyone choosing it, so its stored "auto" becomes Day once; an
 * explicit Service stays, and "auto" chosen after the upgrade is kept as chosen.
 */
function migrateTheme(persisted: unknown, version: number): unknown {
  const state = (persisted ?? {}) as { mode?: ThemeMode };
  return version < 1 && state.mode === "auto" ? { ...state, mode: "day" } : state;
}

/**
 * `serviceFrom`: the outlet's `service_theme_from` as last read while signed in, kept on the station so the lock screen
 * (which cannot read the outlet before a PIN) follows the same schedule; null until then (the default, 18:00).
 */
type ThemeState = { mode: ThemeMode; setMode: (mode: ThemeMode) => void; serviceFrom: string | null; setServiceFrom: (from: string | null) => void };

export const useThemeStore = create<ThemeState>()(
  persist((set) => ({ mode: "day", setMode: (mode) => set({ mode }), serviceFrom: null, setServiceFrom: (serviceFrom) => set({ serviceFrom }) }), {
    name: "sail.pos.theme",
    storage: createJSONStorage(() => localStorage),
    version: 1,
    migrate: (persisted, version) => migrateTheme(persisted, version) as ThemeState,
  }),
);

/* ---- Sound: off by default; a short tone for a new QR order or table request ---- */

type SoundState = { enabled: boolean; setEnabled: (on: boolean) => void };

export const useSoundStore = create<SoundState>()(persist((set) => ({ enabled: false, setEnabled: (enabled) => set({ enabled }) }), { name: "sail.pos.sound", storage: createJSONStorage(() => localStorage) }));

/* ---- Connection --------------------------------------------- */

type ConnectionState = {
  status: ConnectionStatus;
  /** Last moment the station heard from the register. */
  asOf: number | null;
  /** Shown for a few seconds after a reconnect: "Back online". */
  recoveredAt: number | null;
  set: (status: ConnectionStatus, asOf?: number | null) => void;
};

export const useConnectionStore = create<ConnectionState>()((set, get) => ({
  status: "online",
  asOf: null,
  recoveredAt: null,
  set: (status, asOf) => {
    const prev = get().status;
    set({ status, asOf: asOf === undefined ? get().asOf : asOf, recoveredAt: prev !== "online" && status === "online" ? Date.now() : status === "online" ? get().recoveredAt : null });
  },
}));

/* ---- The business day this station just closed ---------------- */

/** Shared by the day panel and the figures beside it, so they show the same closed day (lib/day-close `dayPanelClosed`). */
type DayCloseState = { justClosed: { outletId: string; at: string; day: string } | null; setJustClosed: (c: { outletId: string; at: string; day: string } | null) => void };

export const useDayCloseStore = create<DayCloseState>()((set) => ({ justClosed: null, setJustClosed: (justClosed) => set({ justClosed }) }));

/* ---- Transient UI: undo, notices, pricing, override requests ---------------- */

/** `screen`: the Undo belongs to the screen it was made on (a line added or held) and goes when the person leaves it. */
export type UndoEntry = { id: number; label: string; undo: () => Promise<void> | void; screen?: boolean };
export type Notice = { id: number; text: string; remedy?: string | null; tone: "info" | "alert" | "success"; orderId?: string | null };

export type OverrideRequest = {
  subject: OverrideSubject;
  /** "Void Satay ×10", the verb and object. */
  title: string;
  /** The register's figures for the effect: "already sent · $18.00". */
  quote: string | null;
  /** The lowest role that may approve: the prompt names it, since a Cashier's PIN approves some actions. */
  minRole?: Role;
  resolve: (grant: { override_id: string; approverName: string } | null) => void;
};

export type EditingButtons = { orderId: string; overrideId: string | null };

type UiState = {
  undo: UndoEntry | null;
  notices: Notice[];
  /** Mutations in flight per order; the totals block shows "pricing" after 150 ms. */
  inFlight: Record<string, number>;
  activeSeat: Record<string, number | null>;
  override: OverrideRequest | null;
  /** The menu buttons are being edited on this order's screen; `overrideId` is the Manager's approval a lower role was given. */
  editingButtons: EditingButtons | null;
  setEditingButtons: (editing: EditingButtons | null) => void;
  /** Set by the button editor while it has unsaved edits: asks "Discard changes?" and calls `proceed` only on Discard. */
  leaveGuard: ((proceed: () => void) => void) | null;
  setLeaveGuard: (guard: ((proceed: () => void) => void) | null) => void;
  /** A card payment is on the terminal for the guest: the station neither idles out nor locks after the order meanwhile. */
  terminalWaiting: boolean;
  setTerminalWaiting: (waiting: boolean) => void;
  /** The payment method chosen on Pay, for the customer display; null off that screen. */
  payTenderId: string | null;
  setPayTenderId: (id: string | null) => void;
  showUndo: (label: string, undo: UndoEntry["undo"], opts?: { screen?: boolean }) => void;
  clearUndo: () => void;
  notify: (n: Omit<Notice, "id">, ttlMs?: number) => void;
  dismissNotice: (id: number) => void;
  beginMutation: (orderId: string) => void;
  endMutation: (orderId: string) => void;
  setActiveSeat: (orderId: string, seat: number | null) => void;
  requestOverride: (req: Omit<OverrideRequest, "resolve">) => Promise<{ override_id: string; approverName: string } | null>;
  settleOverride: (grant: { override_id: string; approverName: string } | null) => void;
  /** The station locked: nothing from the last person's session stays on screen for the next one. */
  clearForLock: () => void;
};

let seq = 0;

export const useUiStore = create<UiState>()((set, get) => ({
  undo: null,
  notices: [],
  inFlight: {},
  activeSeat: {},
  override: null,
  editingButtons: null,
  setEditingButtons: (editingButtons) => set({ editingButtons }),
  leaveGuard: null,
  setLeaveGuard: (leaveGuard) => set({ leaveGuard }),
  terminalWaiting: false,
  setTerminalWaiting: (terminalWaiting) => set({ terminalWaiting }),
  payTenderId: null,
  setPayTenderId: (payTenderId) => set({ payTenderId }),
  showUndo: (label, undo, opts) => set({ undo: { id: ++seq, label, undo, screen: opts?.screen } }),
  clearUndo: () => set({ undo: null }),
  notify: (n, ttlMs = 6000) => {
    // Locked, there is no one to tell: an action cut short by the lock (a 401 as the session ended) shows the PIN pad, not an error.
    if (!useSessionStore.getState().token) return;
    const id = ++seq;
    // The same notice again (a refused tap repeated) replaces the one showing: one, never a stack over the screen.
    set({ notices: [...get().notices.filter((x) => x.text !== n.text), { ...n, id }] });
    if (ttlMs > 0) setTimeout(() => get().dismissNotice(id), ttlMs);
  },
  dismissNotice: (id) => set({ notices: get().notices.filter((n) => n.id !== id) }),
  beginMutation: (orderId) => set({ inFlight: { ...get().inFlight, [orderId]: (get().inFlight[orderId] ?? 0) + 1 } }),
  endMutation: (orderId) => set({ inFlight: { ...get().inFlight, [orderId]: Math.max(0, (get().inFlight[orderId] ?? 0) - 1) } }),
  setActiveSeat: (orderId, seat) => set({ activeSeat: { ...get().activeSeat, [orderId]: seat } }),
  requestOverride: (req) =>
    new Promise((resolve) => {
      set({ override: { ...req, resolve } });
    }),
  settleOverride: (grant) => {
    const cur = get().override;
    set({ override: null });
    cur?.resolve(grant);
  },
  clearForLock: () => {
    const cur = get().override;
    set({ undo: null, notices: [], override: null, editingButtons: null, leaveGuard: null });
    cur?.resolve(null);
  },
}));

/**
 * Edit mode, and the Manager's approval it holds, last only while the editor can be on screen: its order open on the
 * order screen. Anything else (another order, a tab, the order closed under it) ends both, whatever unmounted.
 */
export function endEditModeUnlessOpen(orderOnScreen: string | null, open: boolean) {
  const cur = useUiStore.getState().editingButtons;
  if (cur && (!open || cur.orderId !== orderOnScreen)) useUiStore.getState().setEditingButtons(null);
}
/**
 * A way out of the button editor the user starts (a top tab, back, Switch user, Sign out): with unsaved edits it asks
 * once, as Cancel does, and goes on only when they are discarded. A lock and an order closing underneath do not ask.
 */
export function leaveEditor(proceed: () => void) {
  const guard = useUiStore.getState().leaveGuard;
  if (guard) guard(proceed);
  else proceed();
}
useNavStore.subscribe((s) => endEditModeUnlessOpen(s.screen.kind === "order" ? s.screen.orderId : null, true));
