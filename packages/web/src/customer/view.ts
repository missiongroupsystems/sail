import type { CustomerScreen, ScreenLine, ScreenOrder } from "./api";

/**
 * What changes on the customer display from one read to the next: which item to show large, how long the paid screen
 * stays, and how large a figure may be. No amount is worked out here: each is one the register sent.
 */

/** The item last keyed in or changed, shown large; `removed` for one just taken off, struck through until the next change. */
export type Focus = { line: ScreenLine; removed: boolean };
export type Followed = { orderId: string; lines: ScreenLine[]; focus: Focus | null };

const sameLine = (a: ScreenLine, b: ScreenLine) => a.name === b.name && a.quantity === b.quantity && a.share === b.share && a.amount === b.amount && JSON.stringify(a.modifiers) === JSON.stringify(b.modifiers);

/**
 * The order as last read, and its item to show large. An item added or changed takes the place (the last one, when
 * several changed together); otherwise one removed does; with neither, the item there before keeps it.
 */
export function follow(before: Followed | null, order: ScreenOrder): Followed {
  const last = order.lines.at(-1) ?? null;
  const fresh = last && { line: last, removed: false };
  if (!before || before.orderId !== order.id) return { orderId: order.id, lines: order.lines, focus: fresh };
  const was = new Map(before.lines.map((l) => [l.id, l]));
  const changed = order.lines.filter((l) => !was.has(l.id) || !sameLine(was.get(l.id)!, l)).at(-1);
  if (changed) return { orderId: order.id, lines: order.lines, focus: { line: changed, removed: false } };
  const kept = new Set(order.lines.map((l) => l.id));
  const gone = before.lines.filter((l) => !kept.has(l.id)).at(-1);
  if (gone) return { orderId: order.id, lines: order.lines, focus: { line: gone, removed: true } };
  return { orderId: order.id, lines: order.lines, focus: before.focus ?? fresh };
}

/** The items above the large one, oldest first. */
export const olderLines = ({ lines, focus }: Followed): ScreenLine[] => (focus && !focus.removed ? lines.filter((l) => l.id !== focus.line.id) : lines);

/** How long a customer has to read their order number after the cashier has moved on; the next customer's first item ends it. */
export const PAID_HOLD_MS = 20_000;
export type Paid = { screen: CustomerScreen; since: number };

/** The paid screen to go on showing while the POS has nothing open, or null. */
export function heldPaid(screen: CustomerScreen, paid: Paid | null, now: number): CustomerScreen | null {
  return screen.state === "waiting" && paid && now - paid.since < PAID_HOLD_MS ? paid.screen : null;
}

/** Rough widths, in ems, of Geist's semibold figures: enough to keep an amount or an order number on one line. */
const widthOf = (text: string) => [...text].reduce((n, c) => n + (/[.,:' \u00a0\u202f]/.test(c) ? 0.28 : 0.6), 0);
/** The largest size, up to `max`, at which `text` fits in `room` on one line. */
export const fitSize = (text: string, room: number, max: number): number => Math.min(max, Math.floor(room / widthOf(text)));

/** How many rows, from the first, do not fit in `room` with the latest kept; the count's own line takes `label` once any is hidden. */
export function hiddenRows(heights: number[], room: number, label: number): number {
  if (heights.reduce((n, h) => n + h, 0) <= room) return 0;
  let left = room - label;
  let i = heights.length;
  while (i > 0 && heights[i - 1]! <= left) left -= heights[--i]!;
  return i;
}

export const itemCount = (n: number): string => (n === 1 ? "1 item" : `${n} items`);
export const earlierItems = (n: number): string => (n === 1 ? "1 earlier item" : `${n} earlier items`);
