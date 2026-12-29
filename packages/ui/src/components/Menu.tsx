"use client";

import { Check } from "lucide-react";
import type { ReactNode } from "react";
import {
  Header,
  Menu as AriaMenu,
  MenuItem as AriaMenuItem,
  MenuSection,
  MenuTrigger,
  Popover,
  Separator,
  type MenuItemProps as AriaMenuItemProps,
  type MenuProps as AriaMenuProps,
  type PopoverProps,
} from "react-aria-components";
import { cx } from "../lib/cx";
import { Icon } from "./Icon";
import { listItemClass } from "./Select";

export { MenuTrigger };

export type MenuProps<T extends object> = Omit<AriaMenuProps<T>, "className"> & {
  className?: string;
  placement?: PopoverProps["placement"];
  /** Minimum width of the popover; defaults to the trigger width. */
  minWidth?: number;
};

/** A popover menu for the user menu and row actions. Pair with `MenuTrigger`. */
export function Menu<T extends object>({ className, placement = "bottom end", minWidth, ...rest }: MenuProps<T>) {
  return (
    <Popover
      placement={placement}
      offset={4}
      className="min-w-(--trigger-width) rounded-tile bg-surface shadow-popover outline-none data-[entering]:animate-rise-in data-[exiting]:animate-rise-out"
      style={minWidth ? { minWidth } : undefined}
    >
      <AriaMenu {...rest} className={cx("max-h-[min(60vh,420px)] overflow-auto p-1 outline-none", className)} />
    </Popover>
  );
}

export type MenuItemProps = Omit<AriaMenuItemProps, "className" | "children"> & {
  children: ReactNode;
  /** Secondary text to the right ("Day", "Service"). */
  detail?: ReactNode;
  tone?: "default" | "destructive";
  className?: string;
};

export function MenuItem({ children, detail, tone = "default", className, ...rest }: MenuItemProps) {
  return (
    <AriaMenuItem {...rest} className={cx(listItemClass, tone === "destructive" && "text-status-alert", className)}>
      <span className="min-w-0 truncate">{children}</span>
      {detail ? <span className="shrink-0 text-caption text-ink-3">{detail}</span> : null}
    </AriaMenuItem>
  );
}

export function MenuSeparator() {
  return <Separator className="-mx-1 my-1 hairline-t" />;
}

export type MenuChoiceProps<K extends string> = { label: string; options: { id: K; label: string }[]; selectedId: K; onSelect: (id: K) => void };

/** One setting inside a menu: its name, then its options with a tick on the one in use. */
export function MenuChoice<K extends string>({ label, options, selectedId, onSelect }: MenuChoiceProps<K>) {
  return (
    <MenuSection
      selectionMode="single"
      disallowEmptySelection
      selectedKeys={[selectedId]}
      onSelectionChange={(keys) => {
        const next = options.find((o) => keys !== "all" && keys.has(o.id));
        if (next && next.id !== selectedId) onSelect(next.id);
      }}
    >
      <Header className="px-2.5 pt-2 pb-1 text-caption text-ink-2">{label}</Header>
      {options.map((o) => (
        <AriaMenuItem key={o.id} id={o.id} textValue={o.label} className={listItemClass}>
          {({ isSelected }) => (
            <>
              <span className="min-w-0 truncate">{o.label}</span>
              {isSelected ? <Icon icon={Check} size={16} /> : null}
            </>
          )}
        </AriaMenuItem>
      ))}
    </MenuSection>
  );
}
