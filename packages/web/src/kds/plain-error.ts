import { ApiError } from "@/lib/api";

export type PlainError = { message: string; remedy?: string };

/**
 * What the board says when a read of the tickets or a tap on one fails: plain words for a cook, never the register's own
 * ("The register is busy…", a ticket's id). Kept as they are: the client's words for no reply, and a refusal about the
 * ticket itself (409), which the register writes for the kitchen.
 */
export function plainError(e: unknown, doing: "read" | "tap"): PlainError | null {
  if (!e) return null;
  if (e instanceof ApiError) {
    if ((e.status === 0 && e.code === "unavailable") || e.status === 409) return { message: e.message, remedy: e.remedy };
    if (doing === "tap" && e.status === 404) return { message: "This ticket is no longer on the board" };
  }
  // A tap may have gone through although its answer was an error, so the cook looks before tapping again.
  return doing === "read" ? { message: "Tickets aren't loading", remedy: "New tickets may be missing." } : { message: "That may not have worked", remedy: "Check the ticket, then try again." };
}
