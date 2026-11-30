"use client";

import { MenuItem } from "@sail/ui";
import type { RefObject } from "react";
import { Menu as AriaMenu, Popover } from "react-aria-components";

export type DockMenuProps = {
  /** The menu's name for a screen reader, the same as the dock button that opens it. */
  label: string;
  /** The dock button it opens from. */
  anchor: RefObject<HTMLElement | null>;
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  items: { id: string; label: string }[];
  onAction: (id: string) => void;
};

/** A menu that opens from a button of the action dock, in the look of the POS's other menus (`Menu` in @sail/ui). */
export function DockMenu({ label, anchor, isOpen, onOpenChange, items, onAction }: DockMenuProps) {
  return (
    <Popover triggerRef={anchor} isOpen={isOpen} onOpenChange={onOpenChange} placement="top end" offset={4} className="min-w-[280px] rounded-tile bg-surface shadow-popover outline-none data-[entering]:animate-rise-in data-[exiting]:animate-rise-out">
      <AriaMenu
        aria-label={label}
        autoFocus="first"
        onAction={(k) => {
          onOpenChange(false);
          onAction(String(k));
        }}
        className="max-h-[min(60vh,420px)] overflow-auto p-1 outline-none"
      >
        {items.map((i) => (
          <MenuItem key={i.id} id={i.id}>
            {i.label}
          </MenuItem>
        ))}
      </AriaMenu>
    </Popover>
  );
}
