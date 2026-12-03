/**
 * `keepPreviousData` within one outlet: while a filter, date or page changes, the outlet's last figures stay (dimmed)
 * until the new ones arrive. Another outlet's figures never stand in for this one's: on an outlet change the page shows
 * its loading state instead. The previous query counts as this outlet's when its key names the outlet.
 */
export function keepWithinOutlet(outletId: string | null) {
  return <T>(previous: T | undefined, query: { queryKey: readonly unknown[] } | undefined): T | undefined => (outletId && query && JSON.stringify(query.queryKey).includes(outletId) ? previous : undefined);
}
