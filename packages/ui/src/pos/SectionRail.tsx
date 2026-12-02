"use client";

import { ChevronLeft } from "lucide-react";
import type { ReactNode } from "react";
import { Button as AriaButton } from "react-aria-components";
import { cx } from "../lib/cx";
import { Icon } from "../components/Icon";

export type RailItem = { id: string; label: string };

export type SectionRailProps = {
  items: RailItem[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  /** When inside a folder: the folder's name and a way back ("◂ Drinks"). */
  folder?: { label: string; onBack: () => void } | null;
  /** The search field, rendered at the bottom. */
  footer?: ReactNode;
  className?: string;
};

const item =
  "press pos-touch flex min-h-12 w-full items-center gap-2.5 rounded-tile px-3 text-left text-[15px] outline-none transition-colors duration-[120ms] " +
  "data-[pressed]:scale-[0.98] data-[hovered]:bg-surface-2 data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-2 data-[focus-visible]:outline-focus";

/** The section rail: 140pt, the layout's pages as items, the selected one raised on a white chip. */
export function SectionRail({ items, selectedId, onSelect, folder, footer, className }: SectionRailProps) {
  return (
    <nav aria-label="Menu sections" className={cx("flex h-full w-[140px] shrink-0 flex-col gap-1 py-2 pr-2", className)}>
      {/* Inside a folder, the folder is what the grid shows: its row is the raised one, its whole name wraps, and the
          chevron takes it back (round 8, 2). */}
      {folder ? (
        <AriaButton onPress={folder.onBack} aria-current="page" className={cx(item, "gap-1 bg-surface py-3 font-medium text-ink shadow-segment")} aria-label={`Back from ${folder.label}`}>
          <Icon icon={ChevronLeft} size={18} className="shrink-0" />
          <span className="min-w-0 leading-tight break-words">{folder.label}</span>
        </AriaButton>
      ) : null}
      <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto">
        {items.map((it) => {
          const selected = !folder && it.id === selectedId;
          return (
            <AriaButton
              key={it.id}
              onPress={() => onSelect(it.id)}
              aria-current={selected ? "page" : undefined}
              className={cx(item, "min-[1180px]:py-1.5", selected ? "bg-surface font-medium text-ink shadow-segment" : "text-ink-2 data-[hovered]:text-ink")}
            >
              {/* A long name takes a second line, so sections that start alike can be told apart; two lines fit the row. From
                  1180px the rail has the height to show it whole (its width stays: the grid's columns use the rest), and
                  narrower its title and the button's accessible name (its text, never clamped for a screen reader) carry it. */}
              <span title={it.label} className="min-w-0 leading-tight line-clamp-2 [overflow-wrap:anywhere] min-[1180px]:line-clamp-none">{it.label}</span>
            </AriaButton>
          );
        })}
      </div>
      {footer ? <div className="pt-2">{footer}</div> : null}
    </nav>
  );
}
