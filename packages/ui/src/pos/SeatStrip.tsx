"use client";

import { Plus } from "lucide-react";
import { useEffect, useRef } from "react";
import { Button as AriaButton } from "react-aria-components";
import { cx } from "../lib/cx";
import { Icon } from "../components/Icon";

export type SeatStripProps = {
  /** Number of seats shown as chips. */
  seats: number;
  /** The active seat; `null` means Shared (no seat). New lines go to the active seat. */
  active: number | null;
  onChange: (seat: number | null) => void;
  onAddSeat?: () => void;
  className?: string;
};

const chip =
  "press pos-touch min-h-11 items-center rounded-chip text-[14.5px] font-medium whitespace-nowrap tabular outline-none transition-colors duration-[120ms] " +
  "data-[pressed]:scale-[0.97] data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-2 data-[focus-visible]:outline-focus";
/** A seat number and +: round, never squeezed; a row too narrow for them scrolls instead. */
const round = "flex min-w-11 shrink-0 justify-center px-3";
/**
 * Shared: 12px either side of its word when the row has room. A tight row takes up to 4px a side of that (a table of 4
 * on the 400px panel takes 2.5px, as it always has), never the word: the outer 4px are grid tracks that give way to 0.
 */
const shared = "grid min-w-min grid-cols-[minmax(0,4px)_auto_minmax(0,4px)] px-2";

/**
 * The seat strip: Shared, 1…N, and +. Only shown when the station has seats turned on. A big table's seats scroll
 * sideways inside the strip, and the active seat is scrolled into view when it changes.
 */
export function SeatStrip({ seats, active, onChange, onAddSeat, className }: SeatStripProps) {
  const items: (number | null)[] = [null, ...Array.from({ length: seats }, (_, i) => i + 1)];
  const row = useRef<HTMLDivElement>(null);
  // What the row last scrolled for, and whether this device's + is waiting for its seat to appear.
  const last = useRef<{ active?: number | null; seats: number }>({ seats });
  const adding = useRef(false);
  // Scroll the row alone: scrollIntoView would scroll every scrolling ancestor too. Only when the active seat changes or
  // this device adds a seat, so a seat that arrives from elsewhere leaves the row where the waiter put it. Shared brings
  // the start of the row, its Seat label with it; the last seat brings the end, so + stays in reach for the next tap.
  useEffect(() => {
    const el = row.current;
    const moved = active !== last.current.active;
    const added = adding.current && seats > last.current.seats;
    last.current = { active, seats };
    if (added) adding.current = false;
    if (!el || (!moved && !added)) return;
    const behavior: ScrollBehavior = matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth";
    if (active != null && active === seats) {
      el.scrollTo({ left: el.scrollWidth - el.clientWidth, behavior });
      return;
    }
    const target = active == null ? el.firstElementChild : el.querySelector(`[data-seat="${active}"]`);
    if (!target) return;
    const box = el.getBoundingClientRect();
    const t = target.getBoundingClientRect();
    const pad = parseFloat(getComputedStyle(el).paddingLeft) || 0;
    const delta = t.left - pad < box.left ? t.left - pad - box.left : t.right + pad > box.right ? t.right + pad - box.right : 0;
    if (delta) el.scrollBy({ left: delta, behavior });
  }, [active, seats]);
  return (
    <div ref={row} role="group" aria-label="Seat for new lines" className={cx("no-scrollbar flex items-center gap-2 overflow-x-auto overscroll-x-contain px-4 py-2", className)}>
      <span className="shrink-0 pr-1 text-caption whitespace-nowrap text-ink-3">Seat</span>
      {items.map((seat) => {
        const selected = seat === active;
        return (
          <AriaButton
            key={seat ?? "shared"}
            data-seat={seat ?? undefined}
            aria-pressed={selected}
            onPress={() => onChange(seat)}
            className={cx(chip, seat == null ? shared : round, selected ? "bg-primary text-on-primary" : "bg-surface-2 text-ink-2 data-[hovered]:text-ink")}
          >
            {seat ?? <span className="col-start-2">Shared</span>}
          </AriaButton>
        );
      })}
      {onAddSeat ? (
        <AriaButton
          onPress={() => {
            adding.current = true;
            onAddSeat();
          }}
          aria-label="Add a seat"
          className={cx(chip, round, "border border-rule-strong bg-surface text-ink-2 data-[hovered]:bg-surface-2")}>
          <Icon icon={Plus} size={18} />
        </AriaButton>
      ) : null}
    </div>
  );
}
