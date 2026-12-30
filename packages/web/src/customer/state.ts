"use client";

import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import type { Station } from "@/pos/api/types";

type CustomerDisplayState = {
  /** The customer display station's token from pairing. Kept apart from the POS's and the kitchen display's, so one browser can be all three. */
  token: string | null;
  station: Pick<Station, "id" | "outlet_id" | "name"> | null;
  setPaired: (token: string, station: Station) => void;
  unpair: () => void;
};

export const useCustomerDisplayStore = create<CustomerDisplayState>()(
  persist(
    (set) => ({
      token: null,
      station: null,
      setPaired: (token, { id, outlet_id, name }) => set({ token, station: { id, outlet_id, name } }),
      unpair: () => set({ token: null, station: null }),
    }),
    { name: "sail.customer.station", storage: createJSONStorage(() => localStorage), version: 1 },
  ),
);
