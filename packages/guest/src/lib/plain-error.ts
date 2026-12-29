import type { ApiError } from "./api";
import { countItems } from "./format";

/** What the phone was doing when it failed: the sentence says that, not what the register called it. */
export type Doing = "open" | "menu" | "order" | "send" | "ask" | "receipt";

export type PlainError = { message: string; remedy: string };

const FAILED: Record<Doing, PlainError> = {
  open: { message: "We can't open the menu right now", remedy: "Try again, or order with a member of staff." },
  menu: { message: "The menu didn't load", remedy: "Try again, or order with a member of staff." },
  order: { message: "We can't show your order right now", remedy: "Wait a moment, or ask a member of staff." },
  send: { message: "Your order wasn't sent", remedy: "Check your items and try again, or order with a member of staff." },
  ask: { message: "Your request wasn't sent", remedy: "Try again, or ask staff in person." },
  receipt: { message: "We can't open this receipt right now", remedy: "Try again in a moment, or ask the restaurant for a copy." },
};

/** "42 seconds", or "35 minutes" for a wait nobody counts in seconds. */
export function waitWords(seconds: number): string {
  if (seconds < 120) return `${seconds} ${seconds === 1 ? "second" : "seconds"}`;
  return `${Math.ceil(seconds / 60)} minutes`; /* plural-ok: two minutes or more */
}

/** For a send or a staff request that got no clear answer: it may have been done, so nothing here says it was not. */
const UNCLEAR: Partial<Record<Doing, PlainError>> = {
  send: { message: "Your order may not have gone through", remedy: "Check your table's orders, or ask a member of staff, before you order again." },
  ask: { message: "Your request may not have gone through", remedy: "Try again, or ask staff in person." },
};

/**
 * Whether the phone cannot know if the register did what was asked: no reply, a reply it could not read, a 5xx (the
 * register also gives one when it ran out of time while saving), or the first ask still being worked on. Any other
 * refusal is a 4xx, which the register gives only after undoing everything.
 */
export function outcomeUnknown(err: ApiError): boolean {
  return err.status === 0 || err.status === 408 || err.status >= 500 || (err.status === 409 && /still being processed/.test(err.message));
}

/**
 * What to tell the guest about a failure: what happened and what they can do, never more than the phone knows. The
 * register's own words are kept only where they were written for a guest (a dish that ran out, a choice still to make,
 * phone ordering switched off). Anything else, such as a status code, a record id or a browser's error, gets the
 * sentence for what the phone was doing.
 */
export function plainError(err: ApiError, doing: Doing): PlainError {
  const failed = FAILED[doing];
  const unclear = UNCLEAR[doing];
  if (unclear && outcomeUnknown(err)) return unclear;
  // Nothing answered a read: no network, or a reply that took too long.
  if (err.status === 0 && err.code === "unavailable") return { message: "We can't reach the restaurant", remedy: "Check your connection and try again." };
  if (err.isRateLimited) return { message: "Too many tries just now", remedy: err.retryAfterSeconds ? `Try again in ${waitWords(err.retryAfterSeconds)}.` : "Try again in a moment." };
  // 422 `unavailable` and a named choice are the refusals written for the guest.
  if ((err.status === 422 && err.code === "unavailable") || err.groupId) return { message: err.message, remedy: err.remedy ?? failed.remedy };
  if (doing === "send") {
    // A line's id, or the send's key, is already stored: an earlier try that got no clear answer was saved, and the
    // order was changed before this one.
    if (err.code === "idempotency_conflict" || (err.code === "state_conflict" && /same unique value/.test(err.message))) return { message: "Some of this order may already be sent", remedy: UNCLEAR.send!.remedy };
    if (err.code === "state_conflict" && /order is closed/.test(err.message)) return { message: "This table's order is closed", remedy: "Ask a member of staff." };
    const most = err.status === 400 ? /at most (\d+) items/.exec(err.message)?.[1] : undefined;
    if (most) return { message: "Your order is too long to send at once", remedy: `Cut the list to ${countItems(Number(most))}, then send the rest as a second order.` };
    if (err.isNotFound && /on this menu/.test(err.message)) return { message: "Something in your order is no longer on the menu", remedy: "Check your items, or ask a member of staff." };
  }
  return failed;
}
