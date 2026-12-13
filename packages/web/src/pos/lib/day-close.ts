type DayClose = { business_date: string; closed_at: string };
type FloorDay = { business_date: string; day_closed?: DayClose | null; day_to_close?: string; prior_day_closed?: DayClose | null };

/**
 * The business day the POS offers to close: the register's `day_to_close` (the night just before the clock's day while
 * it is open and was traded, so the night just traded until it is closed, even past the cutoff; else the clock's day),
 * else the floor's business day.
 */
export function dayToClose(floor: FloorDay | undefined): string | null {
  return floor?.day_to_close ?? floor?.business_date ?? null;
}

/**
 * Whether the POS's day panel shows a business day as closed, and since when. The register says so once the clock's
 * day was closed early (the floor's `day_closed`) and no earlier day is left to close, and, once the night is closed,
 * while the clock's day has no trading yet (`prior_day_closed`), however the page was opened; the close this panel just
 * made counts only while it is still the day offered, until the floor is read again.
 */
export function dayPanelClosed(justClosed: { at: string; day: string } | null, floor: FloorDay | undefined): { at: string; day: string } | null {
  if (floor?.day_closed && (floor.day_to_close ?? floor.day_closed.business_date) === floor.day_closed.business_date) return { at: floor.day_closed.closed_at, day: floor.day_closed.business_date };
  if (floor?.prior_day_closed) return { at: floor.prior_day_closed.closed_at, day: floor.prior_day_closed.business_date };
  if (justClosed && justClosed.day === dayToClose(floor)) return justClosed;
  return null;
}

/** The day the panel names, and whose figures the Shift page and the Z-report show: the day shown closed, else the day to close. */
export function dayPanelDay(justClosed: { at: string; day: string } | null, floor: FloorDay | undefined): string | null {
  return dayPanelClosed(justClosed, floor)?.day ?? dayToClose(floor);
}
