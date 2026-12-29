import type { Brand, Outlet } from "@/lib/api/types";
import type { RuleBody } from "./rule-form";

type Named = { id: string; name: string };

/** One place by its name, several as a count: "Harbour · Pier", "3 outlets". */
function named(ids: string[], from: Named[], noun: string): string {
  const only = ids.length === 1 ? from.find((x) => x.id === ids[0])?.name : undefined;
  return only ?? `${ids.length} ${ids.length === 1 ? noun : `${noun}s`}`;
}

/**
 * Where a rule applies, to follow what it applies to ("Everything at Harbour · Pier"); null when it applies at every
 * outlet. Read as the register reads the conditions: an outlet must be in every list given, and in no excluded one.
 */
export function describePlace(body: RuleBody, outlets: Pick<Outlet, "id" | "name" | "brand_id">[], brands: Pick<Brand, "id" | "name">[]): string | null {
  const { outlet_ids, excluded_outlet_ids = [], brand_ids } = body.conditions ?? {};
  if (outlet_ids) {
    const at = outlet_ids.filter((id) => {
      const brand = outlets.find((o) => o.id === id)?.brand_id;
      return !excluded_outlet_ids.includes(id) && (!brand_ids || !brand || brand_ids.includes(brand));
    });
    return `at ${named(at, outlets, "outlet")}`;
  }
  const parts = [brand_ids ? `at ${named(brand_ids, brands, "brand")}` : null, excluded_outlet_ids.length ? `except at ${named(excluded_outlet_ids, outlets, "outlet")}` : null];
  return parts.filter(Boolean).join(" ") || null;
}
