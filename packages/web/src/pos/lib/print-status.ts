/** The fields of a print job a round's print mark reads. */
type Job = { id: string; status: string; reprint_of?: string | null };

/**
 * ✓ printed, ◷ waiting or ⚠ not printed for a round, from the register's jobs. A job that expired before it printed is
 * not printed, like a failed one, until a reprint of it is asked for; then the reprint's own state counts.
 */
export function roundPrintStatus(mine: Job[], lateJobIds: Set<string>): "printed" | "waiting" | "late" | null {
  const live = mine.filter((j) => !(j.status === "expired" && mine.some((r) => r.reprint_of === j.id)));
  if (!live.length) return null;
  if (live.some((j) => lateJobIds.has(j.id) || j.status === "failed" || j.status === "expired")) return "late";
  if (live.every((j) => j.status === "printed" || j.status === "rerouted")) return "printed";
  return "waiting";
}
