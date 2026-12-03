/**
 * `keepPreviousData` within one outlet: while a filter, date or page changes, the outlet's last figures stay (dimmed)
 * until the new ones arrive. Another outlet's figures never stand in for this one's: on an outlet change the page shows
 * its loading state instead. The previous query counts as this outlet's when its key names the outlet.
 */
export function keepWithinOutlet(outletId: string | null) {
  return <T>(previous: T | undefined, query: { queryKey: readonly unknown[] } | undefined): T | undefined => (outletId && query && JSON.stringify(query.queryKey).includes(outletId) ? previous : undefined);
}

/**
 * `keepPreviousData` within one brand, as `keepWithinOutlet` is within one outlet: while the page or a filter changes,
 * the brand's last rows stay (dimmed) until the new ones arrive; on a brand change the page shows its loading state,
 * never the other brand's rows. The previous query counts as this brand's when its key names the brand. With no brand
 * (a merchant with none) there is no other brand's rows to show, and the last rows always stay.
 */
export function keepWithinBrand(brandId: string | null) {
  return <T>(previous: T | undefined, query: { queryKey: readonly unknown[] } | undefined): T | undefined => (query && (!brandId || JSON.stringify(query.queryKey).includes(brandId)) ? previous : undefined);
}
