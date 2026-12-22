"use client";

import { ChevronDown, Store } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { Dialog as AriaDialog, DialogTrigger, Popover, Button as AriaButton } from "react-aria-components";
import { cx } from "../lib/cx";
import { outletOwnName } from "../lib/outlet-name";
import { useHydrated } from "../lib/use-hydrated";
import { BrandLogo } from "./BrandLogo";
import { Icon } from "./Icon";
import { Select } from "./Select";

export type ScopeOption = { id: string; name: string; archived?: boolean; /** On an outlet: the one brand it belongs to. */ brandId?: string; /** On a brand: its logo, beside its name in the list and on the closed picker while it is in scope. */ logoUrl?: string | null };
export type ScopeValue = { brandId: string | null; outletId: string | null };

export type ScopePickerProps = {
  merchantName: string;
  brands: ScopeOption[];
  outlets: ScopeOption[];
  value: ScopeValue;
  onChange: (next: ScopeValue) => void;
  /** The outlet the page shows, on a page that works on one outlet while the scope covers all of them. */
  shownOutletId?: string | null;
  /** Icon-only trigger for the collapsed navigation rail. */
  collapsed?: boolean;
  className?: string;
};

export const ALL = "__all__";

/**
 * Merchant ▸ Brand ▸ Outlet. Every back-office page respects the selection. The merchant is fixed by the sign-in.
 * One brand is always chosen (there is no "All brands"), and the outlets offered are that brand's: one of them, or
 * all of them. Choosing another brand goes back to all of its outlets.
 */
export function ScopePicker({ merchantName, brands, outlets, value, shownOutletId, onChange, collapsed, className }: ScopePickerProps) {
  const brand = brands.find((b) => b.id === value.brandId) ?? null;
  const ofBrand = outlets.filter((o) => !brand || o.brandId === undefined || o.brandId === brand.id);
  const outlet = ofBrand.find((o) => o.id === value.outletId) ?? null;
  const brandLabel = brand?.name ?? "No brand yet";
  const outletLabel = outlet?.name ?? "All outlets";
  const allOutlets = brand ? `All outlets of ${brand.name}` : "All outlets";
  const liveBrands = brands.filter((b) => !b.archived);
  const liveOutlets = ofBrand.filter((o) => !o.archived);
  // With all outlets in scope, a page that works on one outlet shows one of them: the trigger still names the scope,
  // and says on a quiet second line which outlet this page shows. With one outlet, all of them is that one.
  const shown = value.outletId === null && liveOutlets.length > 1 ? (ofBrand.find((o) => o.id === shownOutletId) ?? null) : null;
  const summary = `${merchantName} ▸ ${brandLabel} ▸ ${outletLabel}${shown ? `, showing ${shown.name} on this page` : ""}`;
  // The trigger names only what narrows the view, so it fits: one brand with one outlet is just the brand; one brand
  // with several is the outlet part; several brands are the brand, and the outlet's own name once one is chosen.
  const ownOutlet = outlet ? outletOwnName(outlet.name, brand?.name) : "All outlets";
  // Two parts ("Brand · Outlet") when both fit; when they do not, the outlet's own name alone, so the part that
  // changes is never the part cut off.
  const both = liveBrands.length > 1 && outlet ? `${brandLabel} · ${ownOutlet}` : null;
  const single = liveBrands.length > 1 ? (outlet ? ownOutlet : brandLabel) : liveOutlets.length > 1 ? ownOutlet : brandLabel;
  const hydrated = useHydrated();
  const box = useRef<HTMLSpanElement>(null);
  const probe = useRef<HTMLSpanElement>(null);
  const [fits, setFits] = useState(true);
  const [deadLogo, setDeadLogo] = useState<string | null>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!both || !el) return;
    const check = () => setFits((probe.current?.scrollWidth ?? 0) <= el.clientWidth);
    check();
    const watch = new ResizeObserver(check);
    watch.observe(el);
    return () => watch.disconnect();
  }, [both]);

  return (
    <DialogTrigger>
      <AriaButton
        aria-label={`Brand and outlet: ${summary}`}
        // Server-rendered, the button has no handler yet: it says so until then, so an early press is not taken and lost.
        aria-disabled={hydrated ? undefined : true}
        className={cx(
          "press aria-disabled:pointer-events-none flex w-full min-h-11 items-center gap-1.5 rounded-[10px] bg-surface px-2.5 py-2 text-left shadow-[inset_0_0_0_1px_var(--line)] outline-none transition-shadow duration-[120ms]",
          "data-[hovered]:shadow-[inset_0_0_0_1px_var(--line-strong)] data-[pressed]:bg-surface-2",
          "data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-2 data-[focus-visible]:outline-focus",
          collapsed && "justify-center px-0",
          className,
        )}
      >
        {collapsed ? (
          <Icon icon={Store} size={18} className="text-ink" />
        ) : (
          <>
            {/* The brand in scope wears its logo, decoration beside the name. The slot is held at the logo's size while
                it loads, so the text does not move; with no logo, or one that failed to load, no slot. */}
            {brand?.logoUrl && deadLogo !== brand.logoUrl ? (
              <span data-scope-logo="" className="mr-1 inline-flex size-5 shrink-0">
                <BrandLogo src={brand.logoUrl} size={20} onFail={setDeadLogo} />
              </span>
            ) : null}
            {/* The merchant is fixed by the sign-in; the popover and the accessible name carry the full scope. */}
            <span className="flex min-w-0 flex-1 flex-col">
              <span ref={box} className="relative min-w-0 truncate text-[14px] leading-5 font-medium text-ink">
                {both && fits ? both : single}
                {both ? (
                  <span ref={probe} aria-hidden className="invisible absolute top-0 left-0 whitespace-nowrap">
                    {both}
                  </span>
                ) : null}
              </span>
              {shown ? (
                <span data-shown-note="" className="min-w-0 truncate text-caption text-ink-3">
                  {`showing ${outletOwnName(shown.name, brand?.name)} on this page`}
                </span>
              ) : null}
            </span>
            <Icon icon={ChevronDown} size={14} className="shrink-0 text-ink-3" />
          </>
        )}
      </AriaButton>
      <Popover
        placement="bottom start"
        offset={4}
        className="w-[320px] rounded-[14px] bg-surface shadow-popover outline-none data-[entering]:animate-rise-in data-[exiting]:animate-rise-out"
      >
        <AriaDialog aria-label="Choose brand and outlet" className="flex flex-col gap-4 p-4 outline-none">
          <div>
            <p className="text-caption text-ink-3">Merchant</p>
            <p className="text-line text-ink">{merchantName}</p>
          </div>
          <Select
            label="Brand"
            items={brands.filter((b) => !b.archived || b.id === value.brandId).map((b) => ({ id: b.id, label: b.name, leading: b.logoUrl ? <BrandLogo src={b.logoUrl} size={20} /> : undefined }))}
            selectedKey={value.brandId}
            placeholder="No brand yet"
            // Another brand has other outlets: the outlet goes back to all of the new brand's.
            onSelectionChange={(key) => key !== null && key !== value.brandId && onChange({ brandId: key, outletId: null })}
          />
          <Select
            label="Outlet"
            items={[{ id: ALL, label: allOutlets }, ...ofBrand.filter((o) => !o.archived || o.id === value.outletId).map((o) => ({ id: o.id, label: o.name }))]}
            // The scope's own outlet, not the one a page shows while the scope covers all of them: otherwise "All outlets"
            // never reads as chosen, and choosing it looks like it did nothing.
            selectedKey={ofBrand.some((o) => o.id === value.outletId) ? value.outletId : ALL}
            onSelectionChange={(key) => onChange({ ...value, outletId: key === ALL || key === null ? null : key })}
          />
        </AriaDialog>
      </Popover>
    </DialogTrigger>
  );
}
