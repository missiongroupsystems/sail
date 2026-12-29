"use client";

import { Button, Icon, Menu, MenuItem, MenuSeparator, MenuTrigger } from "@sail/ui";
import { ChevronDown } from "lucide-react";
import { lockStation } from "../lib/lock";
import { useApi } from "../hooks/useApi";
import { useOrder } from "../hooks/queries";
import { editAccess } from "../lib/button-edit";
import { approves, ROLE_LABEL } from "../lib/format";
import { useNavStore } from "../state/nav";
import { useSessionStore } from "../state/session";
import { useStationStore } from "../state/station";
import { leaveEditor, useConnectionStore, useThemeStore, useUiStore } from "../state/ui";

/** Name in the top bar, role in its menu: Switch user, Edit buttons (on an order), theme, Sign out. */
export function UserMenu() {
  const api = useApi();
  const staff = useSessionStore((s) => s.staff);
  const mode = useThemeStore((s) => s.mode);
  const setMode = useThemeStore((s) => s.setMode);
  const screen = useNavStore((s) => s.screen);
  const orderId = screen.kind === "order" ? screen.orderId : null;
  const order = useOrder(orderId).data;
  const offline = useConnectionStore((s) => s.status !== "online");
  const editing = useUiStore((s) => s.editingButtons);
  // Taps still on their way to the register: edit mode waits for them, so none is lost under it.
  const sending = useUiStore((s) => (orderId ? (s.inFlight[orderId] ?? 0) > 0 : false)) || Boolean(order?.lines.some((l) => l.optimistic));
  if (!staff) return null;
  // The buttons are edited where they are used: an open order's menu.
  const canEdit = Boolean(order && order.status !== "completed" && !editing);

  const editButtons = async () => {
    const ui = useUiStore.getState();
    if (!orderId) return;
    if (editAccess(staff.role) === "direct") return ui.setEditingButtons({ orderId, overrideId: null });
    const station = useStationStore.getState().station;
    if (!station) return;
    const grant = await ui.requestOverride({ subject: { action: "layouts.edit", target_kind: "station", target_id: station.id, args: {} }, title: "Edit the menu buttons", quote: null, minRole: "manager" });
    // Still on the order the approval was asked on: a PIN pad left open while the order closed opens nothing.
    const screen = useNavStore.getState().screen;
    if (grant && screen.kind === "order" && screen.orderId === orderId) useUiStore.getState().setEditingButtons({ orderId, overrideId: grant.override_id });
  };

  const end = async (note: string | null, resetNav: boolean) => {
    if (resetNav) useNavStore.getState().go({ kind: "floor" });
    await lockStation(api, note);
  };

  const onAction = (key: React.Key) => {
    switch (key) {
      case "switch":
        // The promise about the order is made only when one is open on screen; the next person comes back to it.
        return leaveEditor(() => void end(["order", "bill", "pay"].includes(useNavStore.getState().screen.kind) ? "Switch user: the order stays open for you." : null, false));
      case "signout":
        return leaveEditor(() => void end(null, true));
      case "edit-buttons":
        return void editButtons();
      case "theme-auto":
        return setMode("auto");
      case "theme-day":
        return setMode("day");
      case "theme-service":
        return setMode("service");
    }
  };

  return (
    <MenuTrigger>
      <Button variant="quiet" size="md" aria-label={`${staff.name}, ${ROLE_LABEL[staff.role] ?? staff.role}. Open user menu`} className="min-h-12! gap-1.5! pr-2! pl-3!">
        <span className="text-[14px] font-medium text-ink">{staff.name}</span>
        <Icon icon={ChevronDown} size={16} className="text-ink-2" />
      </Button>
      <Menu minWidth={260} onAction={onAction}>
        <MenuItem id="who" isDisabled detail={ROLE_LABEL[staff.role] ?? staff.role}>
          {staff.name}
        </MenuItem>
        <MenuSeparator />
        <MenuItem id="switch">Switch user</MenuItem>
        {canEdit ? (
          <MenuItem id="edit-buttons" isDisabled={offline || sending} detail={offline ? undefined : sending ? "Sending" : editAccess(staff.role) === "approval" ? approves("manager") : undefined}>
            Edit buttons
          </MenuItem>
        ) : null}
        <MenuSeparator />
        <MenuItem id="theme-auto" detail={mode === "auto" ? "Selected" : undefined}>
          Theme by schedule
        </MenuItem>
        <MenuItem id="theme-day" detail={mode === "day" ? "Selected" : undefined}>
          Day theme
        </MenuItem>
        <MenuItem id="theme-service" detail={mode === "service" ? "Selected" : undefined}>
          Service theme
        </MenuItem>
        <MenuSeparator />
        <MenuItem id="signout">Sign out</MenuItem>
      </Menu>
    </MenuTrigger>
  );
}
