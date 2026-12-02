import { createPosApi, type PosApi } from "@/pos/api/client";
import { useDisplayStore } from "./state";

let client: PosApi | null = null;

/**
 * One register client for the display, reading the display station's token. A 401 for the token in use (station
 * re-paired elsewhere or archived) un-pairs the screen; one for a token the screen has since let go of (a read still on
 * the wire across a re-pair) is about that token and says nothing about the pairing now.
 */
export function kdsApi(): PosApi {
  client ??= createPosApi({
    getToken: () => useDisplayStore.getState().token,
    onUnauthenticated: (_response, sentWith) => {
      if (sentWith !== null && sentWith === useDisplayStore.getState().token) useDisplayStore.getState().unpair();
    },
  });
  return client;
}
