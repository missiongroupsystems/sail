"use client";

import { useEffect } from "react";
import { registerUnreachable } from "@/kds/recovery";
import { showOnCustomerDisplay } from "../api/register";
import type { Station } from "../api/types";
import { createCustomerScreen, hasCustomerDisplay, shownFor } from "../lib/customer-screen";
import { useNavStore } from "../state/nav";
import { useUiStore } from "../state/ui";
import { posApi } from "./useApi";

/** One for the page: what it told the register last outlives a lock and the next sign-in. */
export const customerScreen = createCustomerScreen((shown, still) => showOnCustomerDisplay(posApi(), shown, still), registerUnreachable);

/** While a customer display shows this station, the register is told which order, bill and payment method it has open. */
export function useCustomerDisplay(stations: Station[] | undefined, stationId: string) {
  const linked = hasCustomerDisplay(stations, stationId);
  const screen = useNavStore((s) => s.screen);
  const payTenderId = useUiStore((s) => s.payTenderId);
  useEffect(() => {
    if (linked) customerScreen.show(shownFor(screen, payTenderId));
    else customerScreen.clear();
  }, [linked, screen, payTenderId]);
}
