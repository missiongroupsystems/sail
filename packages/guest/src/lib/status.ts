import type { RoundStage } from "@sail/ui";
import type { GuestLine, GuestOrder, GuestRound, LineStatus, OrderView } from "./types";

/**
 * Where a round is: Sent → Confirmed → Preparing → Ready.
 * pending = Sent; accepted = Confirmed, and Preparing once its items are sent to the kitchen; Ready when nothing of the
 * round is left to send and the kitchen has bumped every ticket of it, at every station (the register's `kitchen_done`:
 * never while a line is held for a later course), or the order is completed;
 * rejected shows "Not accepted" with staff's reason. Each round follows its own tickets, so a second round still being
 * made does not hold back the first, and a first round already bumped does not make the next one Ready: the order's
 * "ready" status speaks for the whole order, not for a round (live-test final2 C-1).
 */
export function roundStage(round: Pick<GuestRound, "status"> & { kitchen_done?: boolean }, order: Pick<GuestOrder, "status"> | null | undefined): RoundStage {
  if (round.status === "rejected") return "rejected";
  if (round.status === "pending") return "sent";
  if (round.kitchen_done || order?.status === "completed") return "done";
  if (round.status === "fired" || order?.status === "fired") return "preparing";
  return "accepted";
}

/**
 * Staff removed every item of a round they had taken: the register leaves a voided line out of the order view (only a
 * turned-down round keeps its lines, struck), so the round is there with none of its lines. The status screen and Our
 * table both show it with its head and a Removed pill rather than leave it out (user test T10 B1).
 */
export function roundRemoved(round: Pick<GuestRound, "status" | "line_ids">, view: Pick<OrderView, "lines"> | null | undefined): boolean {
  if (!view || round.status === "pending" || round.status === "rejected") return false;
  return !view.lines.some((l) => round.line_ids.includes(l.id));
}

/** Whether any line is on the bill (not in a round waiting for staff, and not removed): only then are the table's figures worth showing. */
export function hasBilledLines(view: Pick<OrderView, "lines" | "rounds"> | null | undefined): boolean {
  // Held by staff at the POS is on the bill; only a line of a round still waiting for staff is not.
  const waiting = new Set((view?.rounds ?? []).filter((r) => r.status === "pending").flatMap((r) => r.line_ids));
  return (view?.lines ?? []).some((l) => l.status !== "voided" && !(l.status === "held" && waiting.has(l.id)));
}

/**
 * Whether to tell the guest how to pay: only once something is on the table's bill, while the order is open and the bill
 * has not been asked for yet. Not before anything is ordered, nor while the only round still waits for staff.
 */
export function showsPayPrompt(view: Pick<OrderView, "order" | "rounds" | "lines"> | null | undefined): boolean {
  const order = view?.order;
  if (!order || order.status === "cancelled" || order.status === "completed" || order.bill_requested) return false;
  return hasBilledLines(view);
}

/**
 * Staff removed every item and the order is still open: no line is left on it, none waits for staff, and the register's
 * totals say nothing is due. Table orders then says there is nothing to pay instead of how to pay. Only the register's total
 * decides; with no totals the pay prompt stays.
 */
export function nothingToPay(view: Pick<OrderView, "order" | "rounds" | "lines" | "totals"> | null | undefined): boolean {
  if (!view?.order || view.order.status === "cancelled" || view.order.status === "completed") return false;
  if (view.totals?.total !== 0) return false;
  if (view.lines.some((l) => l.status !== "voided")) return false;
  return view.rounds.length > 0 && view.rounds.every((r) => r.status !== "pending");
}

/**
 * The status a line reads as on the phone. The register stores a guest's lines held while their round waits for staff,
 * and also holds lines staff keep back for a later course. Only the first is "Waiting to be confirmed": once staff accept the
 * round (a send-and-hold keeps its Main held, say), or when staff held a line of their own, the line is accepted and not
 * yet sent, and reads as a pending line does.
 */
export function shownStatus(line: Pick<GuestLine, "status" | "round_id">, rounds: readonly Pick<GuestRound, "id" | "status">[]): LineStatus {
  if (line.status !== "held") return line.status;
  return line.round_id != null && rounds.find((r) => r.id === line.round_id)?.status === "pending" ? "held" : "pending";
}

/** A word for each line on the "Table orders" list (never colour alone), from its `shownStatus`. */
export function lineStatusLabel(line: Pick<GuestLine, "status"> & { kitchen_done?: boolean }, order: Pick<GuestOrder, "status"> | null | undefined): string {
  switch (line.status) {
    case "held":
      return "Waiting to be confirmed";
    case "pending":
      return "Confirmed";
    case "fired":
      return lineDone(line, order) ? "Ready" : "Preparing";
    case "voided":
      return "Removed";
  }
}

/** The register's status tone for a line, mapped to Sail's status tokens. */
export function lineStatusTone(line: Pick<GuestLine, "status"> & { kitchen_done?: boolean }, order: Pick<GuestOrder, "status"> | null | undefined): "sent" | "paid" | "seated" | "ink-2" {
  if (line.status === "fired") return lineDone(line, order) ? "paid" : "sent";
  if (line.status === "pending") return "seated";
  return "ink-2";
}

/** A sent line is Ready once the kitchen bumped its own ticket (the register's `kitchen_done`) or the order is completed. */
function lineDone(line: { kitchen_done?: boolean }, order: Pick<GuestOrder, "status"> | null | undefined): boolean {
  return !!line.kitchen_done || order?.status === "completed";
}
