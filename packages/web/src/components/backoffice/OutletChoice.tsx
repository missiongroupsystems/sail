"use client";

import { Button, Select, cx, outletOwnName, useEdgeFade } from "@sail/ui";
import { useEffect, useState } from "react";
import { brandLeading } from "@/components/office/parts";
import type { Brand, Outlet } from "@/lib/api/types";
import type { Scope } from "@/lib/cookies";
import { useSession } from "@/lib/session-context";
import { useFollowsScope, useScope, useScopeState } from "@/components/ScopeState";
import { useShowOutlet } from "@/components/ShownOutlet";

/**
 * The outlet a page works on: the scope's outlet when one is chosen, otherwise the page's own choice (its first outlet).
 * The scope is the one chosen in this tab (`ScopeStateProvider`), not only the one the server rendered, so the page
 * moves to a newly chosen outlet on the press and asks for its data at once; it needs no server render to follow.
 * `outlets` are the brand's the page was rendered for: right after another brand is chosen they are the previous
 * brand's, until its render lands. Meanwhile the page works on no outlet, so it shows its loading state, never one of
 * the previous brand's outlets under the new brand.
 */
export function useOutletChoice(outlets: Outlet[], rendered: Scope, initial: string | null) {
  const [outletId, setOutletId] = useState<string | null>(initial);
  useEffect(() => setOutletId(initial), [initial]);
  const scope = useScope(rendered);
  useFollowsScope();
  const ofBrand = brandOutlets(outlets, scope.brandId);
  const scoped = ofBrand.find((o) => o.id === scope.outletId) ?? null;
  const shown = scoped?.id ?? (ofBrand.some((o) => o.id === outletId) ? outletId : null);
  useShowOutlet(shown);
  return { outletId: shown, setOutletId, scoped };
}

/** The outlets of the brand in scope; with no brand (a merchant with none), all of them. */
function brandOutlets(outlets: Outlet[], brandId: string | null) {
  return brandId ? outlets.filter((o) => o.brand_id === brandId) : outlets;
}

/**
 * The outlets a page's outlet row offers: the brand in scope's live ones, and the chosen one even when archived. Another
 * brand's are never offered (they are the previous brand's while the new brand's page is on its way).
 */
export function choosableOutlets(outlets: Outlet[], outletId: string | null, brandId: string | null) {
  return brandOutlets(outlets, brandId).filter((o) => !o.archived || o.id === outletId);
}

/**
 * The outlets of the brand in scope, as one row at the top of a page that works per outlet, with the chosen one
 * marked. It is the scope picker's outlet choice laid out flat: choosing here changes the page at once and is
 * remembered the same way, so the picker and every other page follow. Each outlet shows its own name, as the
 * brand is already in scope. A long row scrolls sideways inside itself, faded where there is more: its
 * one grid column may shrink to nothing, so the row never sets a least width for the toolbar or the page around it.
 * With one outlet or none there is nothing to choose, and it renders nothing: the page's own empty state covers none.
 */
export function OutletChoice({ outlets, scope: rendered, outletId, onChange }: { outlets: Outlet[]; scope: Scope; outletId: string | null; onChange: (id: string | null) => void }) {
  const state = useScopeState();
  const scope = state?.scope ?? rendered;
  const brandName = useSession().brands.find((b) => b.id === scope.brandId)?.name;
  const live = choosableOutlets(outlets, outletId, scope.brandId);
  const { ref, onScroll, fadeClass } = useEdgeFade<HTMLElement>([live.length]);
  // As the section tabs do, the chosen outlet is brought to the middle; one too long for that shows its start, clear of
  // the 28px fade.
  useEffect(() => {
    const el = ref.current;
    const chosen = el?.querySelector<HTMLElement>('[aria-current="true"]');
    if (el && chosen && el.scrollWidth > el.clientWidth) el.scrollLeft = Math.max(0, chosen.offsetLeft - Math.max(28, (el.clientWidth - chosen.offsetWidth) / 2));
    onScroll();
  }, [outletId, live.length, ref, onScroll]);
  if (live.length < 2) return null;
  // The tab and the page move on the press; the choice is saved behind them. Every page with this row asks for an
  // outlet's data itself, so nothing waits for the save or for a server render. The choice names the outlet's own brand.
  const choose = (o: Outlet) => {
    const before = outletId;
    onChange(o.id);
    if (o.id !== scope.outletId) state?.choose({ brandId: o.brand_id, outletId: o.id }, { revert: () => onChange(before) });
  };
  return (
    <nav ref={ref} onScroll={onScroll} aria-label="Outlets" className={cx("relative grid max-w-full grid-cols-[minmax(0,max-content)] overflow-x-auto", fadeClass)}>
      <span className="inline-flex h-9 w-max max-sm:h-auto items-center gap-0.5 rounded-[10px] bg-surface-2 p-0.5">
        {live.map((o) => (
          <Button
            key={o.id}
            variant="quiet"
            aria-current={o.id === outletId ? "true" : undefined}
            onPress={() => choose(o)}
            className={cx("h-8! min-h-8! max-sm:h-11! max-sm:min-h-11! shrink-0 rounded-[8px]! px-3! text-[13px] whitespace-nowrap", o.id === outletId ? "bg-surface! text-ink shadow-segment" : "text-ink-2")}
          >
            {outletOwnName(o.name, brandName)}
          </Button>
        ))}
      </span>
    </nav>
  );
}

/**
 * The brand a page works on. With a brand in scope (there always is one once the merchant has a brand), or with one
 * brand, there is nothing to choose and it renders nothing: the scope picker already names the brand.
 */
export function BrandChoice({ brands, scope, brandId, onChange, allowAll }: { brands: Brand[]; scope: Scope; brandId: string | null; onChange: (id: string | null) => void; allowAll?: boolean }) {
  const choosable = brands.filter((b) => !b.archived || b.id === brandId);
  if (brands.some((b) => b.id === scope.brandId) || choosable.length < 2) return null;
  const ALL = "__all__";
  return (
    <Select
      aria-label="Brand"
      variant="toolbar" size="sm"
      items={[...(allowAll ? [{ id: ALL, label: "All brands" }] : []), ...choosable.map((b) => ({ id: b.id, label: b.name, leading: brandLeading(b.logo_url) }))]}
      selectedKey={brandId ?? (allowAll ? ALL : null)}
      onSelectionChange={(k) => onChange(k === ALL ? null : k)}
      placeholder="Choose a brand"
    />
  );
}
