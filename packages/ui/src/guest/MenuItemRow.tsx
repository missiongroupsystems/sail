"use client";

import { Plus } from "lucide-react";
import { Button as AriaButton } from "react-aria-components";
import { cx } from "../lib/cx";
import { Icon } from "../components/Icon";
import { ProductPhoto } from "../components/ProductPhoto";
import { Money } from "../components/Money";
import { useLocale } from "../lib/locale";

export type MenuItemState =
  /** Tapping opens the item sheet. */
  | "orderable"
  /** The table cannot order yet: the row is read-only. */
  | "browse"
  | "sold_out"
  | "unavailable";

export type MenuItemRowProps = {
  name: string;
  /** One line; longer text is clamped to two lines. */
  description?: string | null;
  /** Menu price in cents from the register. */
  price: number;
  /** The price is the lowest the item can be ordered at (its price comes from a required choice): "from $9.00". */
  priceFrom?: boolean;
  state: MenuItemState;
  /** The register's reason when unavailable ("Lunch only, 11:30 am to 2:30 pm"). */
  reason?: string | null;
  /** What a screen reader hears on an unavailable dish shown with no reason (its section's line says it): the app's own wording. */
  unavailableLabel?: string;
  /** "2 left today" when a daily cap is nearly reached. */
  note?: string | null;
  /** How many of this item are already in the basket. */
  inBasket?: number;
  /** The dish's photo, shown small beside its name; loaded only as it scrolls near. A dish without one is the row as ever (no slot). */
  image?: { src: string } | null;
  onPress?: () => void;
  className?: string;
};

const shell = "flex min-h-[68px] w-full items-center gap-3 px-4 py-3 text-left";

/**
 * A typography-led menu item: name, one-line description and price, and a 44px
 * add control when the table can order (it carries the count once the item is in
 * the order). Sold-out items stay listed, greyed, with "Sold out" in place of the
 * price. The parent draws the hairline between rows.
 */
export function MenuItemRow({ name, description, price, priceFrom, state, reason, unavailableLabel = "Not available right now", note, inBasket, image, onPress, className }: MenuItemRowProps) {
  const { money } = useLocale();
  const dim = state === "sold_out" || state === "unavailable";
  const body = (
    <>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className={cx("font-display text-[16px] leading-snug font-medium break-words", dim ? "text-ink-3" : "text-ink")}>{name}</span>
        {description ? <span className="line-clamp-2 text-[13.5px] leading-snug text-ink-3">{description}</span> : null}
        {/* With no reason shown (the section's line says it), a screen reader still hears it on the dish. */}
        {state === "unavailable" ? reason ? <span className="text-caption text-ink-3">{reason}</span> : <span className="sr-only">{unavailableLabel}</span> : null}
        {note && !dim ? <span className="text-caption font-medium text-status-sent">{note}</span> : null}
        {state === "sold_out" ? null : priceFrom ? (
          <span className={cx("mt-0.5 text-[15px]", dim ? "text-ink-3" : "text-ink-2")}>
            from <Money cents={price} size="body" className="text-[15px]" />
          </span>
        ) : (
          <Money cents={price} size="body" className={cx("mt-0.5 text-[15px]", dim ? "text-ink-3" : "text-ink-2")} />
        )}
      </span>
      {/* A photo that does not load, tried twice (replaced since this menu was read), keeps its square as the placeholder. */}
      {image ? <ProductPhoto src={image.src} size={64} className={cx("size-16 rounded-[12px]", dim && "opacity-50")} /> : null}
      {state === "sold_out" ? <span className="shrink-0 rounded-chip bg-surface-2 px-3 py-1.5 text-[12.5px] font-medium text-ink-2">Sold out</span> : null}
      {state === "orderable" ? (
        inBasket ? (
          <span aria-hidden className="flex size-11 shrink-0 items-center justify-center rounded-full bg-brand-accent text-[16px] font-semibold tabular text-on-brand-accent">
            {inBasket}
          </span>
        ) : (
          <span aria-hidden className="flex size-11 shrink-0 items-center justify-center rounded-full bg-surface-2 text-ink transition-colors duration-[120ms] group-data-[pressed]:bg-surface-3">
            <Icon icon={Plus} size={20} strokeWidth={2} />
          </span>
        )
      ) : null}
    </>
  );

  if (state === "orderable" && onPress) {
    // The name replaces the row's content for screen readers, so it carries the price (the badge is a bare number).
    return (
      <AriaButton
        onPress={onPress}
        aria-label={`${name}, ${priceFrom ? "from " : ""}${money(price)}${inBasket ? `, ${inBasket} in your order` : ""}`}
        aria-description={description ?? undefined}
        className={cx("group cursor-default rounded-none outline-none touch-manipulation transition-colors duration-[120ms] data-[pressed]:bg-surface-2 data-[focus-visible]:outline-2 data-[focus-visible]:-outline-offset-2 data-[focus-visible]:outline-focus", shell, className)}
      >
        {body}
      </AriaButton>
    );
  }
  return (
    <div className={cx(shell, className)} aria-disabled={dim || undefined}>
      {body}
    </div>
  );
}
