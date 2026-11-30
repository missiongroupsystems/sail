/**
 * A guest's QR round waiting for staff is not part of the order until it is accepted: the register refuses every staff
 * action on its lines (409, `details.waiting_round`), and Accept or Reject on the round is the way to act on it. These
 * keep the order sheet from offering one. `waiting` is the order sheet's set of the waiting rounds' line ids.
 */

/** The held lines Release all puts back to pending: the order's own, never a waiting round's. */
export function releasableHeldIds(lines: readonly { id: string; status: string }[], waiting: ReadonlySet<string>): string[] {
  return lines.filter((l) => l.status === "held" && !waiting.has(l.id)).map((l) => l.id);
}

/** Whether tapping a row opens the line sheet (edit, void, hold): not on a closed order, a voided line or a waiting one. */
export function opensLineSheet(lineId: string, status: "new" | "held" | "sent" | "voided" | "removed", closed: boolean, waiting: ReadonlySet<string>): boolean {
  return status !== "voided" && status !== "removed" && !closed && !waiting.has(lineId);
}
