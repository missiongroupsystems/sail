"use client";

import { deviceLocale, deviceTimeZone, LocaleProvider, type LocaleSettings } from "@sail/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";
import { ApiError, onOutcomeUnknown } from "@/lib/api";
import { merchantLocale } from "@/lib/locale";
import { PosShell } from "./components/PosShell";
import { useMerchant } from "./hooks/queries";
import { customerScreen } from "./hooks/useCustomerDisplay";
import { NOTHING_OPEN } from "./lib/customer-screen";
import { forgetOwnVersions } from "./hooks/useOrderActions";
import { LockScreen } from "./screens/LockScreen";
import { PairingScreen } from "./screens/PairingScreen";
import { useNavStore } from "./state/nav";
import { leaveEditor } from "./state/ui";
import { useSessionStore } from "./state/session";
import { useStationStore } from "./state/station";

function makeClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 10_000,
        // The event store refreshes on visibility; focus refetches would only add load during service.
        refetchOnWindowFocus: false,
        retry: (count, error) => !(error instanceof ApiError && error.status >= 400 && error.status < 500) && count < 2,
      },
      mutations: { retry: false },
    },
  });
}

/**
 * The station app: one long-lived, client-rendered page.
 * Pairing → lock screen → the signed-in shell with Floor, Orders, Shift and
 * the order screen, all routed in memory.
 */
export default function PosApp() {
  const [client] = useState(makeClient);
  const stationToken = useStationStore((s) => s.token);
  const sessionToken = useSessionStore((s) => s.token);
  useStayOnPos();
  useEffect(() => customerScreen.forget(), [stationToken]);
  // Nobody signed in (a lock, a sign-out, the page opened afresh): a customer display showing this station's order clears.
  const locked = Boolean(stationToken) && !sessionToken;
  useEffect(() => {
    if (locked) customerScreen.show(NOTHING_OPEN);
  }, [locked]);
  // A change the register may or may not have made (its answer was lost twice): show the register's state again.
  useEffect(() => onOutcomeUnknown(() => void client.invalidateQueries()), [client]);
  // An order gone from this station's cache takes the versions its own writes left with it.
  useEffect(
    () =>
      client.getQueryCache().subscribe((e) => {
        const [scope, kind, id] = e.query.queryKey;
        if (e.type === "removed" && scope === "pos" && kind === "order" && typeof id === "string") forgetOwnVersions(id);
      }),
    [client],
  );
  return (
    <QueryClientProvider client={client}>
      {/* An unpaired iPad cannot read the merchant's settings, so pairing uses the iPad's own locale and zone. */}
      <LocaleProvider settings={DEVICE_LOCALE}>
        {!stationToken ? (
          <PairingScreen kind="pos" />
        ) : !sessionToken ? (
          <StationLocale>
            <LockScreen />
          </StationLocale>
        ) : (
          <PosShell key={sessionToken} />
        )}
      </LocaleProvider>
    </QueryClientProvider>
  );
}

/**
 * The browser's back gesture or button stays inside the POS: it goes back one screen (Pay → Bill → Order → Floor)
 * instead of leaving /pos for the page before it, often the back office's sign-in (live-test A-5).
 */
function useStayOnPos() {
  useEffect(() => {
    const hold = () => window.history.pushState({ sailPos: true }, "", window.location.href);
    hold();
    const onPop = () => {
      hold();
      leaveEditor(() => useNavStore.getState().back());
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
}

const DEVICE_LOCALE: LocaleSettings = { currency: null, currencyExponent: null, locale: deviceLocale(), timeZone: deviceTimeZone() };

/** A paired station reads the merchant's settings before sign-in, so the lock screen's clock shows the outlet's time; the iPad's own until they arrive. */
function StationLocale({ children }: { children: ReactNode }) {
  const merchant = useMerchant();
  return <LocaleProvider settings={merchant.data ? merchantLocale(merchant.data.settings) : DEVICE_LOCALE}>{children}</LocaleProvider>;
}
