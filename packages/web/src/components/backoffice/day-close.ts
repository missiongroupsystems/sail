/**
 * When the business day on the end of day report was closed, or null while it is open: the close this page just made, else what
 * the register's report says. A report kept on screen while another day loads (a placeholder) says nothing about the
 * day now chosen, so only a report for that day counts.
 */
export function dayClosedAt(
  date: string,
  justClosed: { business_date: string; closed_at: string } | null,
  report: { data?: { closed?: { closed_at: string } | null } | undefined; isPlaceholderData: boolean },
): string | null {
  if (justClosed?.business_date === date) return justClosed.closed_at;
  if (!report.data || report.isPlaceholderData) return null;
  return report.data.closed?.closed_at ?? null;
}

/**
 * Whether the shown business day may be offered for closing: "closed" (here or before), "open" once that day's own
 * report has loaded and says so, else "loading" (first load, or the previous day's report kept on screen as a
 * placeholder while this one loads), when the close is not offered yet.
 */
export function dayCloseState(
  date: string,
  justClosed: { business_date: string; closed_at: string } | null,
  report: { data?: { closed?: { closed_at: string } | null } | undefined; isPlaceholderData: boolean },
): "loading" | "open" | "closed" {
  if (dayClosedAt(date, justClosed, report)) return "closed";
  return report.data && !report.isPlaceholderData ? "open" : "loading";
}
