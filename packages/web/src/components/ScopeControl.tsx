"use client";

import { ScopePicker, type ScopeValue } from "@sail/ui";
import { useEffect, useRef } from "react";
import type { Brand, Outlet } from "@/lib/api/types";
import { scopeChanged, type Scope } from "@/lib/cookies";
import { postScope } from "@/lib/scope-save";
import { useScopeState } from "./ScopeState";
import { useShownOutlet } from "./ShownOutlet";

export function ScopeControl({ merchantName, brands, outlets, scope: rendered, followed }: { merchantName: string; brands: Brand[]; outlets: Outlet[]; scope: Scope; followed?: boolean }) {
  const state = useScopeState();
  const value = state?.scope ?? rendered;
  const shownOutletId = useShownOutlet();
  // A link took the page to another brand's outlet: remember it, so the next page stays with that brand. Once per brand
  // and outlet: a refresh hands the page a new copy of the same scope, which is not posted again. It is saved as a
  // choice is, one save at a time with the newest winning: a choice made before it lands is the one that stays.
  const remembered = useRef<Scope | null>(null);
  const choose = state?.choose;
  useEffect(() => {
    if (!followed || !scopeChanged(remembered.current, rendered)) return;
    remembered.current = rendered;
    if (choose) choose(rendered, { rendered: true });
    else postScope(rendered).catch(() => undefined);
  }, [followed, rendered, choose]);

  // Shown at once and saved behind it. Another brand brings other outlets, and a page that does not follow the outlet on
  // the client reads the scope on the server: those are rendered again once the choice is saved. A page that follows
  // the outlet asks for the new outlet's data at once, without waiting for either.
  const change = (next: ScopeValue) => {
    if (!scopeChanged(value, next)) return;
    state?.choose(next, { refresh: next.brandId !== value.brandId || !state.followed() });
  };

  // The picker offers the chosen brand's outlets only: each outlet says which brand it belongs to.
  const options = outlets.map((o) => ({ id: o.id, name: o.name, archived: o.archived, brandId: o.brand_id }));
  const brandOptions = brands.map((b) => ({ id: b.id, name: b.name, archived: b.archived, logoUrl: b.logo_url }));
  return (
    <>
      <div className="max-[1099px]:hidden">
        <ScopePicker merchantName={merchantName} brands={brandOptions} outlets={options} value={value} shownOutletId={shownOutletId} onChange={change} />
      </div>
      <div className="min-[1100px]:hidden">
        <ScopePicker merchantName={merchantName} brands={brandOptions} outlets={options} value={value} shownOutletId={shownOutletId} onChange={change} collapsed />
      </div>
    </>
  );
}
