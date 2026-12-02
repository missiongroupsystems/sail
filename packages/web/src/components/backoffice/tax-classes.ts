"use client";

import { percentText } from "@sail/ui";
import { useQuery } from "@tanstack/react-query";
import { req } from "@/lib/api";
import { api } from "@/lib/api.browser";
import type { TaxClass, TaxComponent } from "@/lib/api/types";
import { keys } from "@/lib/query";

/** Every tax class with its rates, archived ones included, so a product or fee on an archived class still shows its name. */
export function useTaxClasses(enabled = true) {
  return useQuery({
    queryKey: keys.taxClasses,
    queryFn: () => req(api.GET("/v1/tax-classes", { params: { query: { include_archived: "true" } } })).then((r) => r.data),
    enabled,
    staleTime: 60_000,
  });
}

/**
 * "VAT 20%", "State sales tax 4% + Local sales tax 4.5%", or "Exempt" for no components. Each component's name with
 * its rate; a name that already ends with its rate ("GST 9%") is not given it twice.
 */
export function componentsText(components: Pick<TaxComponent, "name" | "bps">[]): string {
  if (!components.length) return "Exempt";
  return components
    .map((c) => {
      const rate = `${c.bps < 0 ? `-${percentText(-c.bps)}` : percentText(c.bps)}%`;
      return c.name.replace(/\s+/g, " ").trim().endsWith(rate) ? c.name : `${c.name} ${rate}`;
    })
    .join(" + ");
}

/** The class's rate for every outlet and order type. */
export function defaultRate(c: TaxClass): TaxClass["rates"][number] | undefined {
  return c.rates.find((r) => r.outlet_id === null && r.order_type === null);
}

/** Select items for a tax class picker: active classes, plus `currentId` when it has since been archived. */
export function taxClassItems(classes: TaxClass[], currentId: string | null): { id: string; label: string; description: string }[] {
  return classes
    .filter((c) => !c.archived || c.id === currentId)
    .map((c) => ({ id: c.id, label: c.archived ? `${c.name} (archived)` : c.name, description: componentsText(defaultRate(c)?.components ?? []) }));
}
