/**
 * Whether the POS's day panel shows the business day as closed, and since when. The register says so once the clock's
 * day was closed early (the floor's `day_closed`), however the page was opened; the close this panel just made counts
 * only until the floor is read again.
 */
export function dayPanelClosed(
  justClosed: { at: string; day: string } | null,
  floor: { business_date: string; day_closed?: { business_date: string; closed_at: string } | null } | undefined,
): { at: string; day: string } | null {
  if (floor?.day_closed) return { at: floor.day_closed.closed_at, day: floor.day_closed.business_date };
  if (justClosed && justClosed.day === floor?.business_date) return justClosed;
  return null;
}
