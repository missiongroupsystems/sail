import { and, eq } from "drizzle-orm";
import { db, tx } from "../db/client.js";
import { businessDayCloses, merchantSettings, outlets } from "../db/schema/index.js";
import { businessDateFor, businessDayStart } from "../lib/time.js";
import { AppError } from "../lib/errors.js";

/**
 * Business-day inputs for a merchant (and outlet): the cutoff time and the time
 * zone. Every "today" in the register (event stamping, daily caps, sold-out-for-
 * today, Z-reports, reopen) derives from these, never from the calendar date.
 */
export type BusinessDayInputs = { cutoff: string; timeZone: string };

export async function businessDayInputs(merchantId: string, outletId?: string | null): Promise<BusinessDayInputs> {
  // Both at once: the outlet's cutoff does not depend on the merchant's.
  const [[s], [o]] = await Promise.all([
    db().select({ cutoff: merchantSettings.businessDayCutoff, timezone: merchantSettings.timezone }).from(merchantSettings).where(eq(merchantSettings.merchantId, merchantId)).limit(1),
    outletId ? db().select({ cutoff: outlets.businessDayCutoff }).from(outlets).where(eq(outlets.id, outletId)).limit(1) : Promise.resolve([]),
  ]);
  if (!s) throw AppError.notFound("merchant settings", merchantId);
  return { cutoff: o?.cutoff || s.cutoff, timeZone: s.timezone };
}

/** Time zone and locale printed on the merchant's tickets. */
export async function printLocale(merchantId: string): Promise<{ time_zone: string; locale: string }> {
  const [s] = await db().select({ timezone: merchantSettings.timezone, locale: merchantSettings.locale }).from(merchantSettings).where(eq(merchantSettings.merchantId, merchantId)).limit(1);
  if (!s) throw AppError.notFound("merchant settings", merchantId);
  return { time_zone: s.timezone, locale: s.locale };
}

async function isClosed(outletId: string, businessDate: string): Promise<boolean> {
  const [closed] = await db().select({ id: businessDayCloses.id }).from(businessDayCloses).where(and(eq(businessDayCloses.outletId, outletId), eq(businessDayCloses.businessDate, businessDate))).limit(1);
  return closed != null;
}

/** A closed business day can no longer change (pricing-semantics §10): a correction is a refund on a later day. */
export async function assertBusinessDayOpen(outletId: string, businessDate: string) {
  if (await isClosed(outletId, businessDate)) throw AppError.invariant("business_day_closed", `Business day ${businessDate} is closed`, "Correct it with a refund instead.");
}

/** The calendar day after a YYYY-MM-DD date. */
export function nextDate(date: string): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
}

/**
 * The business day new orders, shifts, payments and refunds are dated on: the clock's, or, once the clock's day has
 * been closed early (before the cutoff), the next one, so a closed day's stored Z-report never changes (§10).
 */
export async function currentBusinessDate(merchantId: string, outletId: string, at = new Date()): Promise<string> {
  return (await businessDayState(merchantId, outletId, at)).business_date;
}

/**
 * The outlet's current business date (`currentBusinessDate`) and, when the clock's business day was closed early (before
 * its cutoff), that day and when it was closed, else null: one read of the inputs and the close, as the floor reports.
 * New orders are then dated on the next day, which cannot be closed until it has started.
 */
export async function businessDayState(merchantId: string, outletId: string, at = new Date()): Promise<{ business_date: string; day_closed: { business_date: string; closed_at: string } | null }> {
  const { today } = await businessToday(merchantId, outletId, at);
  const [closed] = await db().select({ closedAt: businessDayCloses.closedAt }).from(businessDayCloses).where(and(eq(businessDayCloses.outletId, outletId), eq(businessDayCloses.businessDate, today))).limit(1);
  return closed ? { business_date: nextDate(today), day_closed: { business_date: today, closed_at: closed.closedAt.toISOString() } } : { business_date: today, day_closed: null };
}

/** The current business date for a merchant and outlet. */
export async function businessToday(merchantId: string, outletId?: string | null, at = new Date()): Promise<{ bd: BusinessDayInputs; today: string }> {
  const bd = await businessDayInputs(merchantId, outletId);
  return { bd, today: businessDateFor(at, bd.cutoff, bd.timeZone) };
}

/**
 * When the outlet's current business day began: the clock's day's cutoff, or, once that day was closed early, the
 * moment it was closed (what comes after belongs to the next day).
 */
export async function currentBusinessDayStart(merchantId: string, outletId: string, at = new Date()): Promise<Date> {
  const { bd, today } = await businessToday(merchantId, outletId, at);
  const [closed] = await db().select({ closedAt: businessDayCloses.closedAt }).from(businessDayCloses).where(and(eq(businessDayCloses.outletId, outletId), eq(businessDayCloses.businessDate, today))).limit(1);
  return closed?.closedAt ?? businessDayStart(today, bd.cutoff, bd.timeZone);
}

/**
 * The business day a close with no date closes, and the day the POS offers to close: the earliest day of the outlet that
 * is not closed and has a shift, an order or a payment dated on it, else the clock's day. A manager who closes the night
 * just after the cutoff closes the night, not the new, empty day. A day after the clock's (dated so once the clock's day
 * closed early) is never offered: it cannot be closed until it starts.
 */
export async function businessDayToClose(merchantId: string, outletId: string, at = new Date()): Promise<string> {
  const { today } = await businessToday(merchantId, outletId, at);
  // Orders and payments: one index probe per distinct day, oldest first, stopping at the first day not closed.
  // Shifts are few per day and have no date index: one pass.
  const [row] = await tx()<{ d: string | null }[]>`
    with recursive
      o(d) as (
        select min(business_date) from orders where outlet_id = ${outletId}
        union all
        select (select min(business_date) from orders where outlet_id = ${outletId} and business_date > o.d) from o
        where exists (select 1 from business_day_closes c where c.outlet_id = ${outletId} and c.business_date = o.d)
      ),
      p(d) as (
        select min(business_date) from payments where outlet_id = ${outletId}
        union all
        select (select min(business_date) from payments where outlet_id = ${outletId} and business_date > p.d) from p
        where exists (select 1 from business_day_closes c where c.outlet_id = ${outletId} and c.business_date = p.d)
      ),
      open_days(d) as (
        select d from o union all select d from p
        union all
        select business_date from shifts s where s.outlet_id = ${outletId}
      )
    select min(d) as d from open_days
    where d is not null and not exists (select 1 from business_day_closes c where c.outlet_id = ${outletId} and c.business_date = open_days.d)`;
  return row?.d && row.d < today ? row.d : today;
}
