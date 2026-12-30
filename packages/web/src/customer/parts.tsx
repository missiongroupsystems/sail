"use client";

import { brandAccentStyle, brandBackground, cx, useLocale } from "@sail/ui";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { ScreenLine, ScreenOrder, ScreenSettings } from "./api";
import { earlierItems, fitSize, hiddenRows, type Focus } from "./view";

/**
 * The customer display is read from a metre away on whatever screen the counter has, so it is drawn to scale: `--u` is one
 * unit of an 1180 × 820 screen (820 × 1180 upright), and every size here is in it.
 */
const SCALE = "[--u:min(calc(100vw/1180),calc(100dvh/820))] portrait:[--u:min(calc(100vw/820),calc(100dvh/1180))]";
export const TEXT = {
  note: "text-[calc(21*var(--u))] leading-[1.35]",
  menu: "text-[calc(22*var(--u))] leading-[1.3]",
  row: "text-[calc(26*var(--u))] leading-[1.3]",
  label: "text-[calc(30*var(--u))] leading-[1.3] font-medium",
  headline: "font-heading text-[calc(68*var(--u))] leading-[1.04] font-semibold tracking-[-0.035em]",
} as const;
/** What the panel has for a figure on one line, in units: its width less its padding. */
const PANEL_ROOM = 328;
const units = (n: number): CSSProperties => ({ fontSize: `calc(${n} * var(--u))` });

/** The brand's colours as Sail reads them for a page (shared/contrast.ts); a brand without them keeps Sail's own. */
function brandLook(brand: ScreenSettings["brand"] | null): { theme?: "service"; style: CSSProperties } {
  const background = brandBackground(brand?.background_color, brand?.accent_color);
  return { ...(background?.theme === "service" && { theme: "service" as const }), style: { ...brandAccentStyle(brand?.accent_color), ...background?.style } as CSSProperties };
}

/** The two halves every state shares: what the customer reads on the left, and the panel with the figure that matters. */
export function Frame({ settings, aside, children, large = false, panel = "brand", panelContent }: { settings: ScreenSettings | null; /** Beside the logo: "Takeaway". */ aside?: ReactNode; children: ReactNode; /** The logo at its largest, between customers. */ large?: boolean; panel?: "brand" | "quiet"; panelContent: ReactNode }) {
  const { theme, style } = brandLook(settings?.brand ?? null);
  return (
    <main data-theme={theme} style={style} className={cx(SCALE, "flex h-full w-full gap-[calc(16*var(--u))] overflow-hidden bg-bg p-[calc(16*var(--u))] text-ink tabular portrait:flex-col")}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col pt-[calc(20*var(--u))] pr-[calc(20*var(--u))] pb-[calc(24*var(--u))] pl-[calc(24*var(--u))]">
        <header className="flex shrink-0 items-center justify-between gap-[calc(24*var(--u))]">
          <Logo brand={settings?.brand ?? null} large={large} />
          {aside ? <p className="shrink-0 text-[calc(24*var(--u))] text-ink-2">{aside}</p> : null}
        </header>
        {children}
      </div>
      <aside
        className={cx(
          "flex w-[calc(392*var(--u))] shrink-0 flex-col rounded-[calc(14*var(--u))] px-[calc(32*var(--u))] pt-[calc(32*var(--u))] pb-[calc(28*var(--u))] portrait:min-h-[calc(360*var(--u))] portrait:w-full",
          panel === "brand" ? "bg-[var(--brand-accent,var(--ink))] text-[var(--on-brand-accent,var(--bg))]" : "bg-surface-3 text-ink-2",
        )}
      >
        {panelContent}
      </aside>
    </main>
  );
}

/** The brand's logo at its own shape, or its name when it has none or the image cannot be read. */
function Logo({ brand, large }: { brand: ScreenSettings["brand"] | null; large: boolean }) {
  const [failed, setFailed] = useState<string | null>(null);
  const src = brand?.logo_url ?? null;
  if (!brand) return <span />;
  if (!src || src === failed) return <p className="min-w-0 truncate font-heading text-[calc(34*var(--u))] leading-[calc(64*var(--u))] font-semibold tracking-[-0.02em]">{brand.name}</p>;
  return <img src={src} alt={brand.name} onError={() => setFailed(src)} className={cx("min-w-0 object-contain object-left", large ? "h-[calc(90*var(--u))] max-w-[calc(420*var(--u))]" : "h-[calc(64*var(--u))] max-w-[calc(320*var(--u))]")} />;
}

/** Quieter words on the panel: its own ink, a little of the panel mixed in. */
export const ON_PANEL_QUIET = "opacity-85";

/** The panel's figure, always in the same place. A change passes over it once, so a customer looking away notices it. */
export function BigFigure({ label, amount, rows = [], rule = true }: { label: string; amount: number; rows?: { name: string; amount: number }[]; rule?: boolean }) {
  const { money } = useLocale();
  const text = money(amount);
  return (
    <div className="mt-auto pt-[calc(24*var(--u))]">
      {rows.length ? (
        <dl className={cx("mb-[calc(24*var(--u))] flex flex-col gap-[calc(10*var(--u))]", TEXT.row, ON_PANEL_QUIET)}>
          {rows.map((r, i) => (
            <div key={`${r.name}:${i}`} className="flex items-baseline justify-between gap-[calc(16*var(--u))]">
              <dt className="min-w-0 [overflow-wrap:anywhere]">{r.name}</dt>
              <dd className="shrink-0">{money(r.amount)}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      <div aria-live="polite" aria-atomic className={cx(rule && "border-t border-current/30 pt-[calc(24*var(--u))]")}>
        <p className={TEXT.label}>{label}</p>
        <p key={text} style={units(fitSize(text, PANEL_ROOM, 96))} className="customer-flash mx-[calc(-8*var(--u))] rounded-[calc(10*var(--u))] px-[calc(8*var(--u))] font-heading leading-[calc(104*var(--u))] font-semibold tracking-[-0.045em] whitespace-nowrap">
          {text}
        </p>
      </div>
    </div>
  );
}

/** What stands between the items and the total: the subtotal, then each fee, discount and tax as the register named them. */
export function useBreakdown(order: ScreenOrder): { name: string; amount: number }[] {
  const between = [...order.adjustments, ...(order.tax_mode === "exclusive" ? order.taxes : [])];
  const included = order.tax_mode === "inclusive" ? order.taxes.filter((t) => t.amount !== 0).map((t) => ({ name: `Includes ${t.name}`, amount: t.amount })) : [];
  return [...(between.length ? [{ name: "Subtotal", amount: order.subtotal }, ...between] : []), ...included];
}

/** An item's choices, with what each adds: "Iced +$0.50, Less sweet". */
function useNote(line: ScreenLine): string {
  const { money } = useLocale();
  return [...(line.share ? [`${line.share} of this item`] : []), ...line.modifiers.map((m) => (m.price ? `${m.name} ${money(m.price, { signed: true })}` : m.name))].join(", ");
}

function Row({ line }: { line: ScreenLine }) {
  const { money } = useLocale();
  const note = useNote(line);
  return (
    <div className={cx("flex items-baseline py-[calc(10*var(--u))]", TEXT.row)}>
      <span className="w-[calc(56*var(--u))] shrink-0 font-semibold">{line.quantity}</span>
      <span className="min-w-0 flex-1 font-medium [overflow-wrap:anywhere]">
        {line.name}
        {note ? <span className={cx("block font-normal text-ink-2", TEXT.note)}>{note}</span> : null}
      </span>
      <span className="shrink-0 pl-[calc(16*var(--u))]">{money(line.amount)}</span>
    </div>
  );
}

/** The item just keyed in, large, at the foot of the list beside the total. */
export function Newest({ focus }: { focus: Focus }) {
  const { money } = useLocale();
  const { line, removed } = focus;
  const note = useNote(line);
  return (
    <div key={`${line.id}:${line.quantity}:${removed}`} className="pos-line-in mt-[calc(14*var(--u))] shrink-0 border-t border-rule-strong pt-[calc(26*var(--u))]">
      <div className={cx("flex items-baseline font-heading leading-[1.12] font-semibold tracking-[-0.025em]", line.name.length > 20 ? "text-[calc(44*var(--u))]" : "text-[calc(50*var(--u))]", removed && "text-ink-2 line-through decoration-[calc(3*var(--u))]")}>
        <span className="min-w-[calc(56*var(--u))] shrink-0 pr-[calc(16*var(--u))]">{line.quantity}</span>
        <span className="line-clamp-2 min-w-0 flex-1 text-balance [overflow-wrap:anywhere]">{line.name}</span>
        <span className="shrink-0 pl-[calc(16*var(--u))]">{money(line.amount)}</span>
      </div>
      <p className={cx("min-h-[1.3em] pt-[calc(8*var(--u))] pl-[calc(56*var(--u))] text-ink-2", TEXT.row)}>{removed ? "Removed" : note}</p>
    </div>
  );
}

/**
 * As many items as the screen has room for, the latest at the foot; the rest are counted above them. Every row keeps its
 * height while hidden, so what fits is measured, whatever the names and choices run to.
 */
export function Lines({ lines }: { lines: ScreenLine[] }) {
  const box = useRef<HTMLDivElement>(null);
  const label = useRef<HTMLParagraphElement>(null);
  const [hidden, setHidden] = useState(0);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      const heights = [...el.querySelectorAll<HTMLElement>("[data-row]")].map((r) => r.offsetHeight);
      setHidden(hiddenRows(heights, el.clientHeight, label.current?.offsetHeight ?? 0));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [lines]);
  const earlier = lines.slice(0, hidden).reduce((n, l) => n + l.quantity, 0);
  return (
    <div ref={box} className="relative mt-[calc(20*var(--u))] flex min-h-0 flex-1 flex-col justify-end overflow-hidden">
      <p ref={label} className={cx("py-[calc(10*var(--u))] pl-[calc(56*var(--u))] text-[calc(24*var(--u))] text-ink-2", !hidden && "invisible absolute")}>
        {earlierItems(earlier)}
      </p>
      {lines.map((l, i) => (
        <div key={l.id} data-row="" aria-hidden={i < hidden || undefined} className={cx("shrink-0", i < hidden && "invisible absolute inset-x-0")}>
          <Row line={l} />
        </div>
      ))}
    </div>
  );
}

/** How long each page of a menu longer than the screen shows. */
const MENU_PAGE_MS = 12_000;

/** The menu on sale now, two columns to a page; a longer one turns its pages by itself. */
export function MenuPages({ menu }: { menu: ScreenSettings["menu"] }) {
  const { money } = useLocale();
  const box = useRef<HTMLDivElement>(null);
  const [pages, setPages] = useState(1);
  const [page, setPage] = useState(0);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      const gap = parseFloat(getComputedStyle(el).columnGap) || 0;
      setPages(Math.max(1, Math.round((el.scrollWidth + gap) / (el.clientWidth + gap))));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [menu]);
  useEffect(() => {
    setPage(0);
    if (pages < 2) return;
    const t = setInterval(() => setPage((p) => (p + 1) % pages), MENU_PAGE_MS);
    return () => clearInterval(t);
  }, [pages, menu]);
  useEffect(() => {
    const el = box.current;
    if (el) el.scrollLeft = page * (el.clientWidth + (parseFloat(getComputedStyle(el).columnGap) || 0));
  }, [page]);
  return (
    <div className="flex min-h-0 flex-1 flex-col justify-end pt-[calc(32*var(--u))]">
      <div ref={box} className={cx("max-h-full columns-2 gap-[calc(48*var(--u))] overflow-hidden", TEXT.menu)}>
        {menu.map((s) => (
          <section key={s.id} className="mb-[calc(28*var(--u))] break-inside-avoid">
            <h2 className="mb-[calc(10*var(--u))] break-after-avoid font-heading text-[calc(28*var(--u))] leading-[1.2] font-semibold tracking-[-0.015em] text-[var(--brand-accent-text,var(--ink))]">{s.name}</h2>
            <ul className="flex flex-col gap-[calc(10*var(--u))]">
              {s.items.map((i) => (
                <li key={i.id} className={cx("flex break-inside-avoid items-baseline justify-between gap-[calc(16*var(--u))]", i.sold_out && "text-ink-2")}>
                  <span className="min-w-0 text-balance [overflow-wrap:anywhere]">{i.name}</span>
                  <span className="shrink-0">{i.sold_out ? "Sold out" : i.price === null ? "" : money(i.price)}</span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
