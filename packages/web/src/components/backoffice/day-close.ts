/**
 * When the business day on the Z-report was closed, or null while it is open: the close this page just made, else what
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
