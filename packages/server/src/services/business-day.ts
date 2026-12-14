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
export async function businessDayState(merchantId: string, outletId: string, at = new Date()): Promise<{ business_date: string; day_closed: { business_date: string; closed_at: string } | null; bd: BusinessDayInputs }> {
  const { bd, today } = await businessToday(merchantId, outletId, at);
  const [closed] = await db().select({ closedAt: businessDayCloses.closedAt }).from(businessDayCloses).where(and(eq(businessDayCloses.outletId, outletId), eq(businessDayCloses.businessDate, today))).limit(1);
  return closed ? { business_date: nextDate(today), day_closed: { business_date: today, closed_at: closed.closedAt.toISOString() }, bd } : { business_date: today, day_closed: null, bd };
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

/** The calendar day before a YYYY-MM-DD date. */
export function previousDate(date: string): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
}

/**
 * Whether a business day was traded at an outlet: it has a payment, a refund, an order that is not one cancelled with
 * nothing sent (an order opened by mistake and cancelled is not trading), or a shift of it: for the clock's day only
 * one still open (a drawer opened and closed with nothing sold is not trading), for the day before (`prior`) any shift
 * of it, open or closed, so a night with only a drawer counted after the cutoff is still the night to close, never
 * skipped for the new day. There is no other dated cash record (pay-ins, pay-outs) to count. The one definition the day
 * to close is chosen by. An SQL boolean, each probe an indexed lookup of that one day, stopping at the first hit (a
 * CASE is evaluated in order):
 * - payments: `payments_outlet_date_idx` (outlet_id, business_date);
 * - orders: `orders_outlet_business_date_idx` (outlet_id, business_date), and for a cancelled one its lines by
 *   `order_lines_order_idx` (order_id, status): reaches past the day's first order only while its orders are cancelled;
 * - refunds: `refunds_outlet_date_idx` (outlet_id, business_date);
 * - open shifts, by the partial unique indexes on open shifts: `shifts_one_open_per_outlet` (outlet_id) for the
 *   outlet-wide one, and the outlet's stations (`stations_outlet_idx`) then `shifts_one_open_per_station` (station_id).
 *   Not `shifts_outlet_idx` (outlet_id, status): under row-level security a comparison of the status enum is not
 *   leakproof, so that index finds every shift the outlet ever had;
 * - any shift of the day before, opened since `prior` (the start of the day before that: a shift is dated on the
 *   business day it opens in, or the next once that day was closed early): `shifts_outlet_idx` by its outlet_id, the
 *   outlet's shifts read until one of that day (only while that day is not closed). No index has opened_at, so the
 *   window bounds the rows matched, not the rows read.
 * A day with nothing on it reads no rows but the outlet's stations and their open shifts (and, for `prior`, the outlet's shifts).
 */
export function tradedSql(merchantId: string, outletId: string, day: string, prior?: Date) {
  const shift = prior
    ? tx()`when exists (select 1 from shifts where outlet_id = ${outletId} and opened_at >= ${prior.toISOString()}::timestamptz and business_date = ${day}) then true`
    : tx()`when exists (select 1 from shifts where outlet_id = ${outletId} and station_id is null and status = 'open' and business_date = ${day}) then true
    when exists (select 1 from stations st join shifts s on s.station_id = st.id where st.merchant_id = ${merchantId} and st.outlet_id = ${outletId}
      and s.status = 'open' and s.business_date = ${day}) then true`;
  return tx()`case
    when exists (select 1 from payments where outlet_id = ${outletId} and business_date = ${day}) then true
    when exists (select 1 from orders o where o.outlet_id = ${outletId} and o.business_date = ${day}
      and (o.status <> 'cancelled' or exists (select 1 from order_lines l where l.order_id = o.id and l.fired_at is not null))) then true
    when exists (select 1 from refunds where outlet_id = ${outletId} and business_date = ${day}) then true
    ${shift}
    else false end`;
}

/**
 * The business day a close with no date closes, and the day the POS offers to close: the day immediately before the
 * clock's when it is not closed and was traded (`tradedSql`), so a manager who closes the night just after the cutoff
 * closes the night, not the new, empty day; otherwise the clock's day. Nothing older is ever picked: an older day is
 * closed from the back office with its date. A day after the clock's (dated so once the clock's day closed early) is
 * never picked either: it cannot be closed until it starts.
 *
 * `traded` says whether that day was traded (a close with no date refuses an untraded one); `prior_closed` is the close
 * of the night before while the clock's day has no trading yet (and is not closed), so the POS goes on showing the night as
 * closed instead of offering the new, empty day. One query: the two days' closes by `business_day_closes_uq`
 * (outlet_id, business_date), and the probes of `tradedSql` for at most those two days. `inputs` are the outlet's
 * business-day inputs when the caller already read them.
 */
type ToCloseRow = { night_closed: Date | string | null; today_closed: Date | string | null; night_traded: boolean | null; today_traded: boolean };
export async function businessDayToClose(
  merchantId: string,
  outletId: string,
  at = new Date(),
  inputs?: BusinessDayInputs,
): Promise<{ business_date: string; traded: boolean; prior_closed: { business_date: string; closed_at: string } | null }> {
  const bd = inputs ?? (await businessDayInputs(merchantId, outletId));
  const today = businessDateFor(at, bd.cutoff, bd.timeZone);
  const night = previousDate(today);
  // Every brand in view, as the close's own brand check reads them: everyone at the outlet resolves the same day. Only a
  // date and a closed_at leave. Run on its own, never alongside other reads of the transaction (they would see it too).
  const [was] = await tx()<{ brands: string | null }[]>`select current_setting('app.current_brands', true) as brands`;
  if (was?.brands !== "*") await tx()`select set_config('app.current_brands', '*', true)`;
  let row: ToCloseRow | undefined;
  let failed = false;
  try {
    [row] = await tx()<ToCloseRow[]>`
    select n.closed_at as night_closed, t.closed_at as today_closed,
      case when n.closed_at is null then ${tradedSql(merchantId, outletId, night, businessDayStart(previousDate(night), bd.cutoff, bd.timeZone))} end as night_traded,
      ${tradedSql(merchantId, outletId, today)} as today_traded
    from (select 1) one
    left join business_day_closes n on n.outlet_id = ${outletId} and n.business_date = ${night}
    left join business_day_closes t on t.outlet_id = ${outletId} and t.business_date = ${today}`;
  } catch (e) {
    failed = true;
    throw e;
  } finally {
    try {
      if (was?.brands !== "*") await tx()`select set_config('app.current_brands', ${was?.brands ?? ""}, true)`;
    } catch (reset) {
      // As in asSystem: a failed probe (a statement or lock timeout) aborts the transaction, so the reset fails too
      // (25P02); the caller gets the probe's error. The aborted transaction rolls back, setting and all.
      if (!(failed && (reset as { code?: string }).code === "25P02")) throw reset;
    }
  }
  if (row?.night_traded) return { business_date: night, traded: true, prior_closed: null };
  const traded = Boolean(row?.today_traded);
  const prior = row?.night_closed && !traded && !row.today_closed ? { business_date: night, closed_at: new Date(row.night_closed).toISOString() } : null;
  return { business_date: today, traded, prior_closed: prior };
}

/**
 * The day a close with no date closes (`businessDayToClose`), refused when it was not traded: an empty day is closed on
 * purpose, by its date. A day already closed is left to the close to refuse as such.
 */
export async function datelessDayToClose(merchantId: string, outletId: string, at = new Date()): Promise<string> {
  const day = await businessDayToClose(merchantId, outletId, at);
  if (!day.traded && !(await isClosed(outletId, day.business_date)))
    throw AppError.invariant("no_trading", `Business day ${day.business_date} has no trading to close`, "Send business_date to close a day with no trading on purpose.");
  return day.business_date;
}
