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
/** How often an order that stays open is said again: the register takes one not spoken for in 2 minutes off the display. */
export const STILL_OPEN_MS = 30_000;
const RETRY_MS = [1_000, 3_000, 10_000, 30_000];

const same = (a: Shown | null, b: Shown) => a !== null && a.order_id === b.order_id && a.check_id === b.check_id && a.tender_type_id === b.tender_type_id;

/**
 * Tells the register what the station has open: one call at a time and always the latest, so two quick moves cannot
 * arrive the wrong way round and leave an old order in front of the next customer. A call the register could not answer
 * is made again; one it refused is not, and never reaches the cashier, whose work does not depend on it. While an order
 * stays open it is said again, so that a station that dies does not leave it in front of the next customer.
 */
export function createCustomerScreen(send: (shown: Shown, still: boolean) => Promise<void>, retriable: (e: unknown) => boolean) {
  let wanted: Shown | null = null;
  /** What the register last took; null when it is not known, as when the page opens. */
  let told: Shown | null = null;
  let sending = false;
  /** Goes up when the device is paired again: an answer about the station before says nothing of the one it is now. */
  let pairing = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let beat: ReturnType<typeof setTimeout> | null = null;
  let failures = 0;

  const later = (ms: number, still = false) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void flush(still);
    }, ms);
  };
  const flush = async (still = false) => {
    if (sending || timer || !wanted || (!still && same(told, wanted))) return;
    if (beat) clearTimeout(beat);
    beat = null;
    sending = true;
    const now = wanted;
    const on = pairing;
    const again = still && same(told, now);
    try {
      await send(now, again);
      failures = 0;
      if (on === pairing) {
        told = now;
        if (now.order_id) beat = setTimeout(() => void flush(true), STILL_OPEN_MS);
      }
    } catch (e) {
      if (on === pairing) {
        if (retriable(e)) later(RETRY_MS[Math.min(failures++, RETRY_MS.length - 1)]!, again);
        else told = now;
      }
    } finally {
      sending = false;
    }
    void flush();
  };
  return {
    /** The device is paired to another station: what was said of the last one says nothing of this one. */
    forget() {
      told = wanted = null;
      pairing++;
      for (const t of [timer, beat]) if (t) clearTimeout(t);
      timer = beat = null;
    },
    /**
     * Nothing is open here any more. A page that has said nothing has nothing to take back: with no customer display
     * there is no call, and a second tab opened on its lock screen leaves the first one's order alone.
     */
    clear() {
      if (wanted) this.show(NOTHING_OPEN);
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
