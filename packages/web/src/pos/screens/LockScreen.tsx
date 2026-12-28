"use client";

import { BrandLogo, Button, PinPad, brandAccentStyle, useLocale } from "@sail/ui";
import { ProductLogo } from "@/components/ProductLogo";
import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { toApiError } from "@/lib/api";
import { startSession, unpairStation } from "../api/register";
import { useChannelLink, useLayout, useMenu, useWaitingServiceRequests } from "../hooks/queries";
import { useApi } from "../hooks/useApi";
import { useNow, useOnline } from "../lib/device";
import { requestLabel } from "../lib/format";
import { useThemeScheduler } from "../lib/theme";
import { useSessionStore } from "../state/session";
import { useStationStore } from "../state/station";
import { useThemeStore } from "../state/ui";
import { GREY_PILL } from "../components/styles";

/** Requests listed on the lock screen before "+N more". */
const WAITING_SHOWN = 4;

/**
 * The lock screen: the station's name first, the outlet under it, a quiet clock, the tables waiting on staff, and a
 * big PIN pad that unlocks on the 6th digit. Wrong PIN shakes; a lockout shows the register's countdown. The menu and
 * layout load here so the floor is instant after sign-in.
 */
export function LockScreen() {
  const { clock, businessDay, isoDate } = useLocale();
  const api = useApi();
  const station = useStationStore((s) => s.station)!;
  const unpair = useStationStore((s) => s.unpair);
  const updateStation = useStationStore((s) => s.updateStation);
  const signIn = useSessionStore((s) => s.signIn);
  const lockNote = useSessionStore((s) => s.lockNote);
  const now = useNow(1000);

  // Warm the caches while locked (cold start to the floor ≤ 3 s).
  const link = useChannelLink(station.outlet_id, station.brand_id);
  const menu = useMenu(link.data?.id);
  useLayout(station.layout_id);
  // Guests' calls show while the till is locked; answering them needs a PIN.
  const requests = useWaitingServiceRequests(station.outlet_id);
  const online = useOnline();
  // The station's own theme rule, as when signed in: a freshly paired till and one just locked look the same.
  useThemeScheduler(useThemeStore((s) => s.serviceFrom));

  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [lockedUntil, setLockedUntil] = useState<number | null>(null);
  const [pending, setPending] = useState(false);
  const [confirmUnpair, setConfirmUnpair] = useState(false);
  const [unpairing, setUnpairing] = useState(false);
  const [unpairError, setUnpairError] = useState<string | null>(null);
  // The register ends the pairing first; only then does this iPad forget it. Offline, nothing changes and it says so.
  const doUnpair = async () => {
    setUnpairing(true);
    setUnpairError(null);
    try {
      await unpairStation(api);
      unpair();
    } catch (e) {
      const err = toApiError(e);
      if (err.code === "unauthenticated") unpair();
      else setUnpairError(err.status === 0 ? "This iPad is offline, so it is still paired. Unpair it once it is back online." : err.remedy ? `${err.message}. ${err.remedy}` : err.message);
    } finally {
      setUnpairing(false);
    }
  };
  const lockedFor = lockedUntil ? Math.max(0, Math.ceil((lockedUntil - now) / 1000)) : 0;
  // The lockout's message goes with the lock: once the countdown ends, the pad is clear to try again (live-test A-11).
  useEffect(() => {
    if (lockedUntil && lockedFor === 0) {
      setLockedUntil(null);
      setError(null);
    }
  }, [lockedUntil, lockedFor]);

  const complete = useCallback(
    async (value: string) => {
      setPending(true);
      setError(null);
      try {
        const s = await startSession(api, value);
        updateStation(s.station);
        signIn(s.session_token, s.staff, s.expires_in_seconds);
      } catch (e) {
        const err = toApiError(e);
        if (err.code === "rate_limited") {
          const secs = Number(err.details?.retry_after_seconds ?? 30);
          setLockedUntil(Date.now() + secs * 1000);
          setError("Too many wrong PINs.");
        } else if (err.code === "unauthenticated") setError(err.message || "PIN not recognised");
        else setError(err.remedy ? `${err.message}. ${err.remedy}` : err.message);
        setPin("");
      } finally {
        setPending(false);
      }
    },
    [api, signIn, updateStation],
  );

  const outletName = menu.data?.outlet.name ?? "";
  const logo = menu.data?.brand.logo_url ?? null;
  // The brand's accent colours the filled PIN dots only; without one the screen is as it always was.
  const accent = brandAccentStyle(menu.data?.brand.accent_color);
  // Only what the latest poll returned: offline or after a failed poll the list goes, with no banner.
  const waiting = online && !requests.isError ? (requests.data ?? []) : [];

  return (
    <main className="flex h-dvh w-full items-center justify-center bg-bg px-8" style={accent as CSSProperties}>
      <div className="grid w-full max-w-[880px] grid-cols-[1fr_auto] items-center gap-16">
        <section className="flex min-w-0 flex-col">
          <ProductLogo size="card" />
          {/* Staff look for which till this is first; the outlet is second, with the brand's logo before it when it has one. */}
          <h1 className="mt-5 font-heading text-[34px] leading-tight font-semibold tracking-[-0.02em] text-ink wrap-anywhere">{station.name}</h1>
          {outletName ? (
            logo ? (
              <div className="mt-1.5 flex items-center gap-2.5">
                <BrandLogo src={logo} size={24} />
                <p className="min-w-0 text-[18px] text-ink-2">{outletName}</p>
              </div>
            ) : (
              <p className="mt-1.5 text-[18px] text-ink-2">{outletName}</p>
            )
          ) : null}
          {/* Today in the outlet's zone, written as every other date on the till ("Fri, 13 Nov 2026"). */}
          <p className="mt-6 text-[14.5px] tabular text-ink-2">
            {clock(new Date(now))} · {businessDay(isoDate(new Date(now)))}
          </p>
          {waiting.length > 0 ? (
            <ul className="mt-6 flex flex-col gap-1.5" aria-label="Table requests">
              {waiting.slice(0, WAITING_SHOWN).map((q) => (
                <li key={q.id} className="text-[16px] text-ink">
                  Table {q.table_name ?? "?"} · {requestLabel(q.type)} <span className="tabular text-ink-2">· {clock(q.created_at)}</span>
                </li>
              ))}
              {waiting.length > WAITING_SHOWN ? <li className="text-[14.5px] text-ink-2">+{waiting.length - WAITING_SHOWN} more</li> : null}
            </ul>
          ) : null}
          {lockNote ? <p className="mt-6 text-body text-ink-2">{lockNote}</p> : null}
          {/* Unpairing stops this iPad working as the station until a new code is entered, so one tap only asks. */}
          {confirmUnpair ? (
            <div className="mt-8 flex max-w-[400px] flex-col gap-3 rounded-tile border border-rule bg-surface p-4" role="group" aria-label="Unpair this iPad">
              <p className="text-body text-ink wrap-anywhere">This iPad stops working as {station.name} until it is paired again with a new code from the back office.</p>
              {unpairError ? <p role="alert" className="text-body text-status-alert">{unpairError}</p> : null}
              <div className="flex flex-wrap gap-2">
                <Button variant="destructive" size="lg" isPending={unpairing} onPress={() => void doUnpair()}>
                  Unpair this iPad
                </Button>
                <Button variant="quiet" size="lg" isDisabled={unpairing} onPress={() => { setConfirmUnpair(false); setUnpairError(null); }} className={GREY_PILL}>
                  Cancel
                </Button>
              </div>
            </div>
          ) : (
            <div className="mt-8 -ml-3">
              {/* A quiet link: unpairing is rare, and the PIN pad stays the one thing to do here. */}
              <Button variant="quiet" size="md" onPress={() => setConfirmUnpair(true)} className="min-h-12 px-3 text-ink-2! underline decoration-rule-strong underline-offset-4">
                Unpair this iPad…
              </Button>
            </div>
          )}
        </section>
        <div className="flex flex-col items-center gap-2 rounded-[20px] bg-surface px-10 pt-9 pb-10 shadow-e2">
          <p className="text-[14.5px] text-ink-2">Enter your PIN</p>
          <PinPad
            value={pin}
            onChange={(next) => {
              // A new PIN started: the last one's error goes (a lockout's stays with its countdown).
              if (pin === "" && next !== "" && !lockedFor) setError(null);
              setPin(next);
            }}
            onComplete={complete}
            error={error}
            lockedForSeconds={lockedFor || null}
            isPending={pending}
            accent={"--brand-accent" in accent}
          />
        </div>
      </div>
    </main>
  );
}
