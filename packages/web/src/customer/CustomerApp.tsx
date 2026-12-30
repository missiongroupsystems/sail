"use client";

import { deviceLocale, deviceTimeZone, LocaleProvider, type LocaleSettings } from "@sail/ui";
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { merchantLocale } from "@/lib/locale";
import { registerUnreachable, retryDelay } from "@/kds/recovery";
import { POS_API_URL } from "@/pos/api/client";
import { OutletStream } from "@/pos/events/stream";
import { useWakeLock } from "@/pos/lib/device";
import { PairingScreen } from "@/pos/screens/PairingScreen";
import { customerApi, getCustomerScreen, getScreenSettings, type CustomerScreen, type ScreenSettings } from "./api";
import { NoStationScreen, OfflineScreen, OrderScreen, PaidScreen, PayingScreen, WaitingScreen } from "./screens";
import { useCustomerDisplayStore } from "./state";
import { follow, heldPaid, PAID_HOLD_MS, type Followed, type Paid } from "./view";

const DEVICE_LOCALE: LocaleSettings = { currency: null, currencyExponent: null, locale: deviceLocale(), timeZone: deviceTimeZone() };
const keys = { screen: ["customer", "screen"] as const, settings: ["customer", "settings"] as const };
/** A blip shorter than this keeps the order on screen; past it the customer is sent to the cashier. */
const LOST_AFTER_MS = 4_000;
/**
 * The screen is read again this often even when nothing is signalled: a connection can die without saying so, and then the
 * read that fails is what tells. It also catches a signal that was missed.
 */
const SCREEN_EVERY_MS = 10_000;
/** Dishes come on and go off sale by the clock, which no event says. */
const SETTINGS_EVERY_MS = 10 * 60_000;
/** A save in the back office can be several events: one read for the burst. */
const SETTLE_MS = 500;

/**
 * The customer display (/customer): a paired station that faces the customer and shows the order open on one POS station,
 * as the cashier keys it in. It is only looked at: nothing on it can be tapped, and every amount is the register's.
 */
export default function CustomerApp() {
  const [queryClient] = useState(() => new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, refetchOnWindowFocus: false, retry: false } } }));
  const token = useCustomerDisplayStore((s) => s.token);
  const station = useCustomerDisplayStore((s) => s.station);
  return (
    <QueryClientProvider client={queryClient}>
      <LocaleProvider settings={DEVICE_LOCALE}>{token && station ? <Display key={token} name={station.name} /> : <Pairing />}</LocaleProvider>
    </QueryClientProvider>
  );
}

function Pairing() {
  const setPaired = useCustomerDisplayStore((s) => s.setPaired);
  const qc = useQueryClient();
  return (
    <PairingScreen
      device="screen"
      kind="customer"
      hint="In the back office, open Settings › Stations, choose the customer display station and select “Pair a device”. Enter the 6 digits here."
      onPaired={(token, station) => {
        qc.clear();
        setPaired(token, station);
      }}
    />
  );
}

/** A register that cannot answer for now is read again by itself, backing off; no one stands at this screen to retry. */
const againWhenUnreachable = (q: { state: { status: string; error: unknown; errorUpdateCount: number } }): number | false => (q.state.status === "error" && registerUnreachable(q.state.error) ? retryDelay(q.state.errorUpdateCount) : false);

function Display({ name }: { name: string }) {
  useWakeLock(true);
  const qc = useQueryClient();
  const readsBefore = useScreenStream();
  const screen = useQuery({ queryKey: keys.screen, queryFn: () => getCustomerScreen(customerApi()), refetchInterval: (q) => againWhenUnreachable(q) || SCREEN_EVERY_MS, refetchIntervalInBackground: true, notifyOnChangeProps: "all" });
  const settings = useQuery({ queryKey: keys.settings, queryFn: () => getScreenSettings(customerApi()), refetchInterval: (q) => againWhenUnreachable(q) || SETTINGS_EVERY_MS, refetchIntervalInBackground: true });
  // What was read before the connection came back may be the last customer's order: it counts again once read since.
  // Reads are counted, not timed: a tablet's clock can be put back.
  const current = readsBefore !== null && screenReads(qc) > readsBefore;
  const lost = useLasting(!current || screen.isError || (settings.isError && !settings.data), LOST_AFTER_MS);
  if (lost) return <OfflineScreen settings={settings.data ?? null} />;
  if (!screen.data || !settings.data) return null;
  return (
    <LocaleProvider settings={merchantLocale(settings.data.locale)}>
      <Shown screen={screen.data} settings={settings.data} name={name} />
    </LocaleProvider>
  );
}

function Shown({ screen: read, settings, name }: { screen: CustomerScreen; settings: ScreenSettings; name: string }) {
  const [seen, setSeen] = useState<{ read: CustomerScreen; followed: Followed | null; paid: Paid | null }>({ read, followed: null, paid: null });
  const fresh = seen.read !== read || (read.order !== null && seen.followed === null);
  const now = Date.now();
  // Worked out as the read arrives, not in an effect, so the item just keyed in is never drawn a frame late.
  const current = fresh
    ? {
        read,
        followed: read.order ? follow(seen.followed, read.order) : null,
        paid: read.state === "paid" ? (seen.paid?.screen.order?.id === read.order?.id ? { screen: read, since: seen.paid!.since } : { screen: read, since: now }) : read.state === "waiting" ? seen.paid : null,
      }
    : seen;
  if (fresh) setSeen(current);
  const held = heldPaid(read, current.paid, now);
  const [, tick] = useState(0);
  const until = held && current.paid ? current.paid.since + PAID_HOLD_MS : null;
  useEffect(() => {
    if (until === null) return;
    const t = setTimeout(() => tick((n) => n + 1), Math.max(0, until - Date.now()) + 50);
    return () => clearTimeout(t);
  }, [until]);

  const screen = held ?? read;
  const { order } = screen;
  if (!settings.shows_station) return <NoStationScreen settings={settings} name={name} />;
  if (screen.state === "paid" && order && screen.paid) return <PaidScreen settings={settings} order={order} paid={screen.paid} />;
  if (screen.state === "pay" && order) return <PayingScreen settings={settings} order={order} payment={screen.payment} />;
  if (screen.state === "order" && order && current.followed) return <OrderScreen settings={settings} order={order} followed={current.followed} />;
  return <WaitingScreen settings={settings} />;
}

/** How many times the screen has been read. */
const screenReads = (qc: QueryClient): number => qc.getQueryState(keys.screen)?.dataUpdateCount ?? 0;

/**
 * Live updates: the register signals that the order or the display's settings changed, and each is read again. Returns
 * how many reads of the screen there had been when the connection now up was made, or null while there is none.
 */
function useScreenStream(): number | null {
  const qc = useQueryClient();
  const [readsBefore, setReadsBefore] = useState<number | null>(null);
  useEffect(() => {
    let connection = 0;
    let settling: ReturnType<typeof setTimeout> | null = null;
    const readSettings = () => {
      if (settling) clearTimeout(settling);
      settling = setTimeout(() => void qc.refetchQueries({ queryKey: keys.settings }), SETTLE_MS);
    };
    const stream = new OutletStream({
      baseUrl: POS_API_URL,
      path: "/v1/customer-screen/stream",
      getToken: () => useCustomerDisplayStore.getState().token,
      // There is no log to catch up on: the screen as it is now is the whole answer.
      fetchEvents: async () => {
        await qc.refetchQueries({ queryKey: keys.screen });
        return { data: [], latest_seq: 0, has_more: false };
      },
      onEvents: () => undefined,
      onChange: (change) => {
        if (change.aggregate_kind && change.aggregate_kind !== "order") readSettings();
      },
      onStatus: (status) => {
        if (status === "online") return;
        connection++;
        setReadsBefore(null);
      },
      // Each connection starts from what the register says now: something may have changed while there was none.
      onConnected: () => {
        const mine = ++connection;
        // A read already on its way was asked before this connection: it is dropped, not waited for.
        void qc.cancelQueries({ queryKey: keys.screen }).then(() => {
          if (mine !== connection) return;
          setReadsBefore(screenReads(qc));
          void qc.refetchQueries({ queryKey: keys.screen });
        });
        readSettings();
      },
    });
    stream.start();
    return () => {
      connection++;
      stream.stop();
      if (settling) clearTimeout(settling);
    };
  }, [qc]);
  return readsBefore;
}

/** Whether `on` has been true for `ms` without a break. */
function useLasting(on: boolean, ms: number): boolean {
  const [lasted, setLasted] = useState(false);
  useEffect(() => {
    if (!on) return setLasted(false);
    const t = setTimeout(() => setLasted(true), ms);
    return () => clearTimeout(t);
  }, [on, ms]);
  return on && lasted;
}
