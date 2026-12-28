/**
 * What the bar's page buttons call the tickets past each edge of the board. The board and the Earlier days view run
 * oldest first (kitchen_tickets.list by fire), so the left edge hides older tickets and the right edge newer ones; the
 * Bumped list runs latest first (`done=true`, by bump), so there it is the other way round.
 */
export function pageWords(view: "board" | "earlier" | "done"): { before: "older" | "newer"; after: "older" | "newer" } {
  return view === "done" ? { before: "newer", after: "older" } : { before: "older", after: "newer" };
}
