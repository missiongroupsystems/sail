"use client";

import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { ChevronRight, Ellipsis, Folder, KeyRound } from "lucide-react";
import { Button as AriaButton } from "react-aria-components";
import { cx } from "../lib/cx";
import { Icon } from "../components/Icon";
import { ProductPhoto } from "../components/ProductPhoto";
import { useLocale } from "../lib/locale";
import { tileBand } from "./tileColours";

export type TileProps = {
  label: string;
  /** Register price for the current order type, in cents. Omitted on folders. */
  priceCents?: number | null;
  /** The price is the lowest the item can be ordered at (its price comes from a required choice): "from $9.00". */
  priceFrom?: boolean;
  colour: string;
  onPress: () => void;
  /** "Sold out" in place of the price (the tile stays in place so the layout never shifts). */
  soldOut?: boolean;
  /** Reason shown instead of "Sold out" when the item is unavailable for another reason. */
  unavailableReason?: string | null;
  /** Shown as "3 left" beside the price when 5 or fewer remain (what is left after the lines already added, this order's included). */
  capRemaining?: number | null;
  /** The access level the tile needs that the signed-in role lacks: "Cashier", "Manager", "Admin". */
  restrictedTo?: string | null;
  isDisabled?: boolean;
  /** How many of this item are on the order already: a black count badge in the corner. */
  onOrder?: number;
  /** The item needs a choice before it can be added (a required modifier group): a quiet ⋯ after the price, left out when "3 left" takes the room. */
  needsChoice?: boolean;
  /**
   * Photos on (the station's choice): the product's photo address, across the top, or null for the quiet placeholder.
   * Left out, photos are off and the tile is text and colour only.
   */
  photo?: string | null;
  className?: string;
};

const frame = (height: string) =>
  `press pos-touch relative flex ${height} w-full max-w-[136px] shrink-0 flex-col overflow-hidden rounded-tile border border-rule bg-surface text-left outline-none ` +
  "transition-[background-color,border-color,transform] duration-[120ms] " +
  "data-[hovered]:border-rule-strong data-[pressed]:scale-[0.97] data-[pressed]:bg-surface-2 " +
  "data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-2 data-[focus-visible]:outline-focus";
/**
 * Every tile in a grid is one height: 96px, or with photos on 140px, a 56px band across the top (the photo, the quiet
 * placeholder, or on a folder its glyph) and 84px under it: the name straight under the band, the price row at the
 * foot, room for a two-line name or an approval row, and only one line's space left over beside a one-line name.
 */
const base = (photos?: boolean) => frame(photos ? "h-[140px]" : "h-24");
const BAND_PX = 56;
/** The text block: on a photo tile the padding is tighter, so the 84px under the band holds what 96px does without one. */
const body = (photos?: boolean) => cx("flex min-h-0 flex-1 flex-col justify-between px-3", photos ? "pt-2 pb-2" : "pt-3 pb-2.5");
/** The band's glyph (no photo, or a folder): lighter than any ink, on the same fill. */
const GLYPH = "text-tile-glyph";

/** A tile's name: two lines at most, with the ellipsis at the end of the second when even that is not enough. */
const nameClass = "text-line leading-[1.25] font-medium [overflow-wrap:anywhere]";

/**
 * Names break between words ("Garden / salad", never "Garden sal-/ad" beside a count badge); only a name with a word
 * too long for a line of the tile is hyphenated, where the language allows (final review B-P15).
 */
export function tileHyphens(label: string): string {
  return label.split(/\s+/).some((w) => w.length >= 11) ? "hyphens-auto" : "hyphens-manual";
}

/**
 * Keeps the first line clear of the mark in the tile's top-right corner: an invisible copy of it (so it is exactly as
 * wide), floated right and only one line tall. It reaches 2px past the name's padding, as the mark does.
 */
function CornerSpacer({ className, children }: { className: string; children: ReactNode }) {
  return (
    <span aria-hidden className={cx("invisible float-right -mr-0.5 ml-1.5 h-4 overflow-hidden tabular", className)}>
      {children}
    </span>
  );
}

/**
 * What the price row gives up when it is too narrow for all of it: `steps` is how many things can give way (in order,
 * "· 3 left" moving to the row above, then the needs-a-choice mark), and `step` how many have. Measured on the row as laid
 * out (fonts, currency, locale and the cell's width included): "Rp 45.000" or "$1,234.50" leaves no room for the count
 * at 136px while "12,50 €" does, and below 900px a cell can be 120px, so no character count can tell. Until the row has
 * been measured nothing gives way (as the server renders it). The row itself is watched, so a cell that narrows (an iPad
 * turned to portrait) is measured again, and one that widens past the width the last step was taken at starts over.
 */
export function usePriceRowFit(fitKey: string, steps: number): { rowRef: RefObject<HTMLSpanElement | null>; step: number } {
  const rowRef = useRef<HTMLSpanElement>(null);
  const [fit, setFit] = useState<{ key: string; step: number; width: number } | null>(null);
  const step = fit && fit.key === fitKey ? Math.min(fit.step, steps) : 0;
  const tookAt = fit && fit.key === fitKey ? fit.width : 0;
  useLayoutEffect(() => {
    const row = rowRef.current;
    if (steps === 0 || !row) return;
    const check = () => {
      const width = row.clientWidth;
      if (step > 0 && width > tookAt + 0.5) setFit(null);
      else if (step < steps && row.scrollWidth > width + 0.5) setFit({ key: fitKey, step: step + 1, width });
    };
    check();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(check);
    // The row for a cell that narrows or widens; what is in it for a web font that arrives later and widens the price.
    ro.observe(row);
    for (const child of Array.from(row.children)) ro.observe(child);
    return () => ro.disconnect();
  }, [fitKey, steps, step, tookAt]);
  return { rowRef, step };
}

/**
 * A catalogue tile: up to 136 × 96 (it fills a narrower grid cell) on the white sheet, the tile's colour as a small dot
 * beside the price (never a stripe along an edge), the name in medium, the price in tabular figures, and a count badge
 * when the item is on the order.
 */
export function Tile(props: TileProps) {
  const { money } = useLocale();
  const unavailable = props.soldOut || Boolean(props.unavailableReason);
  const lowStock = !unavailable && props.capRemaining != null && props.capRemaining <= 5;
  const choice = !unavailable && Boolean(props.needsChoice);
  // First "3 left" moves up (the mark then comes back beside the price), then the mark gives way.
  const steps = (lowStock ? 1 : 0) + (choice ? 1 : 0);
  const { rowRef, step } = usePriceRowFit(`${props.priceFrom ? "from " : ""}${props.priceCents != null ? money(props.priceCents) : ""}|${props.capRemaining ?? ""}|${choice}`, steps);
  return <TileView {...props} stockAbove={lowStock && step >= 1} choiceGivesWay={choice && step === steps} rowRef={rowRef} />;
}

/**
 * The tile as drawn. `stockAbove` puts "3 left" on the row above the price (beside the approval when there is one), for
 * a price too long to share its row: the price is never cut, and the name then takes one line, as with an approval.
 * `choiceGivesWay` leaves the needs-a-choice mark out of a row too narrow for it (the accessible name still says it).
 */
export function TileView({ label, priceCents, priceFrom, colour, onPress, soldOut, unavailableReason, capRemaining, restrictedTo, isDisabled, onOrder, needsChoice, photo, className, stockAbove = false, choiceGivesWay = false, rowRef }: TileProps & { stockAbove?: boolean; choiceGivesWay?: boolean; rowRef?: RefObject<HTMLSpanElement | null> }) {
  const { money } = useLocale();
  const unavailable = soldOut || Boolean(unavailableReason);
  const lowStock = !unavailable && capRemaining != null && capRemaining <= 5;
  const above = lowStock && stockAbove;
  // The price row has room for the price and one more thing: "3 left" matters more, so the mark gives way to it (and
  // comes back when "3 left" has moved up). An approval has a row of its own above the price (beside the price it was cut
  // on every tile), so the name takes one line.
  const choiceMark = needsChoice && !choiceGivesWay && (!lowStock || above);
  const photos = photo !== undefined;
  return (
    <AriaButton
      onPress={onPress}
      isDisabled={isDisabled}
      className={cx(base(photos), photos && "pt-[56px]", className)}
      aria-label={[label, priceCents != null && !unavailable ? `${priceFrom ? "from " : ""}${money(priceCents)}` : null, needsChoice && !unavailable ? "needs a choice" : null, onOrder ? `${onOrder} on the order` : null, soldOut ? "sold out" : unavailableReason, lowStock ? `${capRemaining} left` : null, restrictedTo ? `needs ${restrictedTo} approval` : null]
        .filter(Boolean)
        .join(", ")}
    >
      {photos ? <ProductPhoto src={photo} size={BAND_PX} glyphClassName={GLYPH} className={cx("absolute inset-x-0 top-0 h-[56px] w-full", unavailable && "opacity-50")} /> : null}
      <span className={body(photos)}>
        {/* The count badge has an invisible twin floated into the first line, so only the text beside it gives way: the
            second line keeps the tile's full width ("Cheeseburger deluxe" stays whole with a 12 badge). A word longer
            than the room beside the badge breaks, hyphenated where the language allows. */}
        <span className={cx(nameClass, restrictedTo || above ? "line-clamp-1" : "line-clamp-2", tileHyphens(label), unavailable ? "text-ink-3" : "text-ink")}>
          <span className="block">
            {onOrder ? <CornerSpacer className="min-w-5 px-1.5 text-[12px] font-semibold">{onOrder}</CornerSpacer> : null}
            {label}
          </span>
        </span>
        {/* One state at a time in the foot: "Sold out" in place of the price, never drawn over it (final review B-P11);
            "5 left" beside the price, so the count badge stays in view (round 8, 3). The register takes a line's cap when
            it is added, so the badge and "left" together say what the order holds and what more it can take. */}
        <span className="flex flex-col items-start gap-1">
          {/* The key and the role, as an approval reads on the order dock; the accessible name says "needs Manager approval". */}
          {restrictedTo || above ? (
            <span className="flex items-center gap-1.5">
              {/* Beside "3 left" the role does not fit at 136px, so the key stands alone; the accessible name still says it. */}
              {restrictedTo ? (
                <span aria-hidden className="inline-flex items-center gap-1 rounded-chip bg-status-bill-tint px-1.5 text-[12px] leading-[20px] font-medium whitespace-nowrap text-status-bill">
                  <Icon icon={KeyRound} size={12} />
                  {above ? null : restrictedTo}
                </span>
              ) : null}
              {above ? <span className="text-caption leading-[20px] font-medium whitespace-nowrap text-status-sent tabular">{capRemaining} left</span> : null}
            </span>
          ) : null}
          {unavailable ? (
            <span className="text-caption font-medium text-status-alert">{soldOut ? "Sold out" : "Unavailable"}</span>
          ) : (
            <span ref={rowRef} className="flex w-full min-w-0 items-center gap-1.5 overflow-hidden">
              <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ backgroundColor: tileBand(colour) }} />
              {priceCents != null ? <span className="shrink-0 tabular text-[14px] whitespace-nowrap text-ink-2">{priceFrom ? "from " : ""}{money(priceCents)}</span> : null}
              {/* The sheet opens first: the same three dots as a button that opens more ("Share between bills…"), in the quietest ink. */}
              {choiceMark ? <Icon icon={Ellipsis} size={16} className="text-ink-3" /> : null}
              {lowStock && !above ? <span className="shrink-0 text-caption font-medium whitespace-nowrap text-status-sent tabular">· {capRemaining} left</span> : null}
            </span>
          )}
        </span>
      </span>
      {onOrder ? <span aria-hidden className={cx("absolute top-2 right-2.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-ink px-1.5 text-[12px] font-semibold text-surface tabular", photos && "mt-[56px]")}>{onOrder}</span> : null}
    </AriaButton>
  );
}

export type FolderTileProps = {
  label: string;
  colour: string;
  count?: number;
  onPress: () => void;
  /** The station shows photos: as tall as the product tiles beside it, with a folder glyph on the same band. */
  tall?: boolean;
  className?: string;
};

/** A folder tile: the same footprint with a ▸ corner; with photos on, a folder glyph on the band a product without a photo has. */
export function FolderTile({ label, colour, count, onPress, tall, className }: FolderTileProps) {
  return (
    <AriaButton onPress={onPress} className={cx(base(tall), tall && "pt-[56px]", className)} aria-label={`${label}, folder${count != null ? ` with ${count} ${count === 1 ? "item" : "items"}` : ""}`}>
      {tall ? (
        <span aria-hidden data-folder-band className={cx("absolute inset-x-0 top-0 flex h-[56px] items-center justify-center bg-surface-2", GLYPH)}>
          <Icon icon={Folder} size={Math.round(BAND_PX * 0.4)} />
        </span>
      ) : null}
      <span className={body(tall)}>
        <span className={cx(nameClass, "line-clamp-2", tileHyphens(label), "text-ink")}>
          <span className="block">
            <span aria-hidden className="float-right -mr-1 ml-1 h-4 w-[18px]" />
            {label}
          </span>
        </span>
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ backgroundColor: tileBand(colour) }} />
          <span className="text-[14px] text-ink-2 tabular">{count != null ? `${count} ${count === 1 ? "item" : "items"}` : "Open"}</span>
        </span>
      </span>
      <Icon icon={ChevronRight} size={18} className={cx("absolute top-2.5 right-2 text-ink-3", tall && "mt-[56px]")} />
    </AriaButton>
  );
}
