"use client";

import { createPosApi, type PosApi } from "../api/client";
import { useSessionStore } from "../state/session";
import { useStationStore } from "../state/station";
import { useUiStore } from "../state/ui";

let singleton: PosApi | null = null;

/** PIN tokens a lock let go of, each with the station token in use when it did (a few, newest last). */
const locked = new Map<string, string>();

/** Called by a lock before it lets a PIN token go: an answer for that token can still be about the pairing in use. */
export function noteLocked(pinToken: string): void {
  const station = useStationStore.getState().token;
  if (!station) return;
  locked.delete(pinToken);
  locked.set(pinToken, station);
  if (locked.size > 8) locked.delete(locked.keys().next().value!);
}

/** A PIN token a lock let go of on the pairing still in use (same station token), not one of a pairing since ended. */
const lockedOnThisPairing = (sentWith: string | null) => sentWith !== null && useStationStore.getState().token !== null && locked.get(sentWith) === useStationStore.getState().token;

/** Said on the pairing screen when the register ended this iPad's pairing. */
export const NOT_PAIRED = "This iPad is no longer paired to its station. Enter a new code from the back office.";

/** The PIN session token when someone is signed in, otherwise the station token (lock screen, pairing). */
export function currentToken(): string | null {
  return useSessionStore.getState().token ?? useStationStore.getState().token;
}

/** One client per station page. It reads the current token on every request, so switching user needs no rebuild. */
export function posApi(): PosApi {
  if (!singleton) {
    singleton = createPosApi({
      getToken: currentToken,
      onUnauthenticated: (response, sentWith) => {
        // Sent with a token this iPad has already let go of: the answer is about that token, not the current one. A read
        // still on the wire when the person pressed Unpair would otherwise come back 401 and say the register ended the
        // pairing (capture run, unpair offline). One exception: a PIN token a lock let go of on the pairing still in use
        // (the lock ends it with that token) can still learn that this pairing was ended, and that is acted on.
        const inUse = sentWith === currentToken();
        if (!inUse && !lockedOnThisPairing(sentWith)) return;
        void response
          .json()
          .then((b: { details?: { reason?: string } } | null) => b?.details?.reason ?? null)
          .catch(() => null)
          .then((reason) => {
            // The pairing itself was ended (in the back office, or another iPad paired): straight to pairing, saying so
            // once, rather than "Your session ended" and then a PIN pad that cannot work (final review B-P15).
            if (reason === "station_unpaired" && (inUse || lockedOnThisPairing(sentWith))) {
              useSessionStore.getState().lock(NOT_PAIRED);
              useUiStore.getState().clearForLock();
              useStationStore.getState().unpair();
              return;
            }
            // A 401 while signed in means the PIN session ended on the register: lock, keep the station paired.
            // The register has already ended it, so there is nothing to end; the PIN pad says why.
            if (inUse && useSessionStore.getState().token) {
              useSessionStore.getState().lock("Your session ended. Sign in again.");
              useUiStore.getState().clearForLock();
            }
          });
      },
    });
  }
  return singleton;
}

export function useApi(): PosApi {
  return posApi();
}
