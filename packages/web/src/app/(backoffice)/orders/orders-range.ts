const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Whether All orders' range can be asked for. An empty To is today, so a From after today is as backwards as a From
 * after To: either is refused here, with the message under To, and the register is asked nothing.
 */
export function rangeValid(from: string, to: string, today: string | null): boolean {
  const end = DATE.test(to) ? to : today;
  return !(DATE.test(from) && end && DATE.test(end)) || from <= end;
}

/**
 * Today's list: the business day's orders, after any order still open from another day. Those come first, as each is one
 * somebody has forgotten, and Today's "Open now" counts them.
 */
export function withStillOpen<T extends { business_date: string }>(day: T[], open: T[], today: string): T[] {
  return [...open.filter((o) => o.business_date !== today), ...day];
}

/**
 * The rows to show from a list asked for `limit + 1`: at most `limit`, and whether there were more (the cap line).
 * Nothing at all while the range is invalid, so an earlier range's rows, counts and cap never stand under its message.
 */
export function shownOrders<T>(data: T[] | undefined, valid: boolean, limit: number): { rows: T[]; more: boolean } | undefined {
  if (!valid || !data) return undefined;
  return { rows: data.slice(0, limit), more: data.length > limit };
}
