import { BrandLogo, useHydrated } from "@sail/ui";
import { useState, type ReactNode } from "react";

/**
 * Page-level building blocks for the Menu, Floor & QR, Team, Settings and Audit pages, so their lists, sheets and
 * dialogs read as one grammar: a two-line table cell, a sentence-case section label over a bordered group, and the
 * grey secondary pill used beside a sheet's primary action.
 */

/** Joins class names, dropping falsy values. */
function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

/**
 * A secondary action in a sheet or dialog footer: a grey fill and no outline, next to the ink primary. Applied to a
 * `Button variant="secondary"` (the `!` wins over the variant's white fill and border).
 */
export const greyPill = "border-transparent! bg-surface-2! data-[hovered]:bg-surface-3! data-[pressed]:bg-surface-3!";

/** The same grey pill for an action that removes or archives: the word in the alert ink. */
export const greyPillAlert = `${greyPill} not-data-[disabled]:text-status-alert!`;

/** A table cell with a name and a quieter line under it. Long unbroken names wrap instead of widening the column. */
export function TwoLine({ primary, meta, mono, className }: { primary: ReactNode; meta?: ReactNode; mono?: boolean; className?: string }) {
  return (
    <span className={cx("block min-w-0", className)}>
      {/* "anywhere", not "break-word": a 126-character name then wraps in its column instead of pushing the others off (E-L2). */}
      <span className={cx("block font-medium text-ink [overflow-wrap:anywhere]", mono && "font-mono text-[13px]")}>{primary}</span>
      {meta ? <span className="block text-[12px] leading-[1.45] text-ink-3 [overflow-wrap:anywhere]">{meta}</span> : null}
    </span>
  );
}

/** A brand's logo beside its name in a list, a cell or a read-only line: small, so it never competes with the name. */
export const BRAND_LOGO_SIZE = 20;

/**
 * The brand's name with its logo before it; with no logo, or one that fails to load, the name alone, exactly as it
 * was (in a table cell, still on one line). Beside a logo the name stays on one line and truncates, with the full name
 * on hover.
 */
export function WithLogo({ logo, children, afterMount }: { logo: string | null | undefined; children: ReactNode; /** Table cells: see `CellWithLogo`. */ afterMount?: boolean }) {
  const [dead, setDead] = useState<string | null>(null);
  const hydrated = useHydrated();
  const name = (
    <span className={cx("min-w-0 truncate", afterMount && "max-w-60")} title={typeof children === "string" ? children : undefined}>
      {children}
    </span>
  );
  const shown = logo && dead !== logo;
  // A table cell truncates the name the same with or without a logo; elsewhere a name with no logo is the name alone.
  if (!shown && !afterMount) return children;
  return (
    <span className="inline-flex min-w-0 max-w-full items-center gap-2.5 align-top">
      {shown ? afterMount && !hydrated ? <span data-logo-slot="" aria-hidden className="size-5 shrink-0" /> : <BrandLogo src={logo} size={BRAND_LOGO_SIZE} onFail={setDead} /> : null}
      {name}
    </span>
  );
}

/**
 * A brand cell in a table. A logo can be a large data address, and a server-rendered table would repeat it once per
 * row, so the cell's logo comes only once the page runs in the browser; its slot is held from the first paint, so the
 * name does not move when it arrives. A table that sizes its columns to their content would widen the column to fit
 * a long name on one line, so the cell holds the name to 15rem (a fixed width: such a table ignores a percentage when it
 * sizes a column) and truncates the rest, with or without a logo; in a table with fixed columns it keeps to its cell.
 */
export function CellWithLogo({ logo, children }: { logo: string | null | undefined; children: ReactNode }) {
  return (
    <WithLogo logo={logo} afterMount>
      {children}
    </WithLogo>
  );
}

/** A brand's logo before its name in a select's list (`leading` on an item); nothing for a brand without one. */
export const brandLeading = (logo: string | null | undefined) => (logo ? <BrandLogo src={logo} size={BRAND_LOGO_SIZE} /> : undefined);

/** A quieter single-line cell value that still wraps a long unbroken word. */
export function Quiet({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cx("text-ink-2 [overflow-wrap:anywhere]", className)}>{children}</span>;
}

/** The label over a group in a sheet or a page: 13px, sentence case, secondary ink. Quiet type, not a tag. */
export function SectionLabel({ children, className, as: Tag = "h3", id }: { children: ReactNode; className?: string; as?: "h2" | "h3"; id?: string }) {
  return (
    <Tag id={id} className={cx("text-[13px] leading-[1.4] font-medium text-ink-2", className)}>
      {children}
    </Tag>
  );
}

/**
 * A labelled block in a sheet: the section label, an optional hint, then its fields in a bordered group (or bare
 * with `flat`, for lists that draw their own rows).
 */
export function SheetSection({
  title,
  hint,
  aside,
  flat,
  children,
  className,
}: {
  title?: ReactNode;
  hint?: ReactNode;
  aside?: ReactNode;
  flat?: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cx("flex flex-col gap-2.5", className)}>
      {title || aside ? (
        <div className="flex items-baseline justify-between gap-3">
          {title ? <SectionLabel>{title}</SectionLabel> : <span />}
          {aside}
        </div>
      ) : null}
      {hint ? <p className="-mt-1 text-[13px] leading-[1.45] text-ink-3">{hint}</p> : null}
      {flat ? children : <Group className="flex flex-col gap-4 p-4">{children}</Group>}
    </section>
  );
}

/** A bordered group with the panel radius. */
export function Group({ children, className, as: Tag = "div" }: { children: ReactNode; className?: string; as?: "div" | "ul" | "ol" }) {
  return <Tag className={cx("rounded-panel border border-rule", className)}>{children}</Tag>;
}

/** The row of filters and actions above a list. Actions sit at the right and wrap under the filters on a phone. */
export function Toolbar({ children, actions, className }: { children?: ReactNode; actions?: ReactNode; className?: string }) {
  return (
    <div className={cx("mb-4 flex flex-wrap items-center gap-2", className)}>
      {children}
      {actions ? <div className="ml-auto flex flex-wrap items-center justify-end gap-2">{actions}</div> : null}
    </div>
  );
}
