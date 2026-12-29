import type { ApiError } from "./api";

/** What the phone was doing when it failed: the sentence says that, not what the register called it. */
export type Doing = "open" | "menu" | "order" | "send" | "ask" | "receipt";

export type PlainError = { message: string; remedy: string };

const FAILED: Record<Doing, PlainError> = {
  open: { message: "We can't open the menu right now", remedy: "Try again, or order with a member of staff." },
  menu: { message: "The menu didn't load", remedy: "Try again, or order with a member of staff." },
  order: { message: "We can't show your order right now", remedy: "Wait a moment, or ask a member of staff." },
  send: { message: "Your order wasn't sent", remedy: "Try again, or order with a member of staff." },
  ask: { message: "Your request wasn't sent", remedy: "Try again, or ask staff in person." },
  receipt: { message: "We can't open this receipt right now", remedy: "Try again in a moment, or ask the restaurant for a copy." },
};

/** "42 seconds", or "35 minutes" for a wait nobody counts in seconds. */
export function waitWords(seconds: number): string {
  if (seconds < 120) return `${seconds} ${seconds === 1 ? "second" : "seconds"}`;
  return `${Math.ceil(seconds / 60)} minutes`; /* plural-ok: two minutes or more */
}

/**
 * What to tell the guest about a failure: what happened and what they can do. The register's own words are kept only
 * where they were written for a guest (a dish that ran out, a choice still to make, phone ordering switched off).
 * Anything else, such as a status code, a record id or a browser's error, gets the sentence for what the phone was doing.
 */
export function plainError(err: ApiError, doing: Doing): PlainError {
  const failed = FAILED[doing];
  // No answer at all: no network, or a reply that took too long.
  if (err.status === 0 && err.code === "unavailable") return { message: "We can't reach the restaurant", remedy: "Check your connection and try again." };
  if (err.isRateLimited) return { message: "Too many tries just now", remedy: err.retryAfterSeconds ? `Try again in ${waitWords(err.retryAfterSeconds)}.` : "Try again in a moment." };
  // 422 `unavailable` and a named choice are the refusals written for the guest.
  if ((err.status === 422 && err.code === "unavailable") || err.groupId) return { message: err.message, remedy: err.remedy ?? failed.remedy };
  if (doing === "send") {
    // The first send is still on its way (a retry carries the same key), so this is not a refusal.
    if (err.status === 409 && /still being processed/.test(err.message)) return { message: "Your order is still being sent", remedy: "Wait a moment, then try again." };
    if (err.code === "state_conflict") return { message: "This table can't take more orders right now", remedy: "Ask a member of staff." };
    if (err.isNotFound) return { message: "Something in your order is no longer on the menu", remedy: "Check your items, or ask a member of staff." };
  }
  return failed;
}
