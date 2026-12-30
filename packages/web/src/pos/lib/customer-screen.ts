import type { Station } from "../api/types";
import type { Screen } from "../state/nav";

/** What this station has open, as the register keeps it for the customer displays that show the station. */
export type Shown = { order_id: string | null; check_id: string | null; tender_type_id: string | null };
export const NOTHING_OPEN: Shown = { order_id: null, check_id: null, tender_type_id: null };

/** What the customer should see for the screen the cashier is on. */
export function shownFor(screen: Screen, payTenderId: string | null): Shown {
  if (screen.kind === "order" || screen.kind === "bill") return { ...NOTHING_OPEN, order_id: screen.orderId };
  if (screen.kind === "pay") return { order_id: screen.orderId, check_id: screen.checkId, tender_type_id: payTenderId };
  return NOTHING_OPEN;
}

/** Whether a customer display shows this station: with none, the station tells the register nothing. */
export const hasCustomerDisplay = (stations: Pick<Station, "kind" | "archived" | "shows_station_id">[] | undefined, stationId: string): boolean => (stations ?? []).some((s) => s.kind === "customer" && !s.archived && s.shows_station_id === stationId);

/**
 * Leaving Pay can come in the same moment as the payment (a station that locks after each order), before the display has
 * read that it was paid: the paid bill stays up this long, and the display keeps it a while from there.
 */
export const AFTER_PAY_MS = 3_000;
const RETRY_MS = [1_000, 3_000, 10_000, 30_000];

const same = (a: Shown | null, b: Shown) => a !== null && a.order_id === b.order_id && a.check_id === b.check_id && a.tender_type_id === b.tender_type_id;

/**
 * Tells the register what the station has open: one call at a time and always the latest, so two quick moves cannot
 * arrive the wrong way round and leave an old order in front of the next customer. A call the register could not answer
 * is made again; one it refused is not, and never reaches the cashier, whose work does not depend on it.
 */
export function createCustomerScreen(send: (shown: Shown) => Promise<void>, retriable: (e: unknown) => boolean) {
  let wanted: Shown | null = null;
  /** What the register last took; null when it is not known, as when the page opens. */
  let told: Shown | null = null;
  let sending = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let failures = 0;

  const later = (ms: number) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void flush();
    }, ms);
  };
  const flush = async () => {
    if (sending || timer || !wanted || same(told, wanted)) return;
    sending = true;
    const now = wanted;
    try {
      await send(now);
      told = now;
      failures = 0;
    } catch (e) {
      if (retriable(e)) later(RETRY_MS[Math.min(failures++, RETRY_MS.length - 1)]!);
      else told = now;
    } finally {
      sending = false;
    }
    void flush();
  };
  return {
    /** The device is paired to another station: what was said of the last one says nothing of this one. */
    forget() {
      told = wanted = null;
    },
    show(shown: Shown) {
      const leavingPay = shown.order_id === null && (wanted ?? told)?.check_id != null;
      const waiting = timer !== null && shown.order_id === null && wanted?.order_id === null;
      wanted = shown;
      if (waiting) return;
      if (timer) clearTimeout(timer);
      timer = null;
      if (leavingPay) later(AFTER_PAY_MS);
      else void flush();
    },
  };
}
