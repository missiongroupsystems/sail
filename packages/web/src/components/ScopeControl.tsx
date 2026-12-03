"use client";

import { ScopePicker, type ScopeValue } from "@sail/ui";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { Brand, Outlet } from "@/lib/api/types";
import { scopeChanged, type Scope } from "@/lib/cookies";
import { useShownOutlet } from "./ShownOutlet";

export function ScopeControl({ merchantName, brands, outlets, scope, followed }: { merchantName: string; brands: Brand[]; outlets: Outlet[]; scope: Scope; followed?: boolean }) {
  const router = useRouter();
  const [value, setValue] = useState<ScopeValue>(scope);
  const shownOutletId = useShownOutlet();
  useEffect(() => setValue(scope), [scope]);
  // A link took the page to another brand's outlet: remember it, so the next page stays with that brand. Once per brand
  // and outlet: a refresh hands the page a new copy of the same scope, which is not posted again.
  const remembered = useRef<Scope | null>(null);
  useEffect(() => {
    if (!followed || !scopeChanged(remembered.current, scope)) return;
    remembered.current = scope;
    void fetch("/api/prefs", { method: "POST", keepalive: true, headers: { "content-type": "application/json" }, body: JSON.stringify({ scope }) });
  }, [followed, scope]);

  const change = async (next: ScopeValue) => {
    setValue(next);
    // keepalive: the choice is still remembered when the next click leaves the page before the reply.
    await fetch("/api/prefs", { method: "POST", keepalive: true, headers: { "content-type": "application/json" }, body: JSON.stringify({ scope: next }) });
    router.refresh();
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
