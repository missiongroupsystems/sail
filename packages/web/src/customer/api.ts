import { req } from "@/lib/api";
import type { operations } from "@/lib/api/schema";
import { createPosApi, type PosApi } from "@/pos/api/client";
import { useCustomerDisplayStore } from "./state";

type Answer<O extends keyof operations> = operations[O] extends { responses: { 200: { content: { "application/json": { data: infer D } } } } } ? D : never;
/** What the display shows now, with the register's own amounts. */
export type CustomerScreen = Answer<"customer_screen.get">;
export type ScreenOrder = NonNullable<CustomerScreen["order"]>;
export type ScreenLine = ScreenOrder["lines"][number];
/** What it looks like, and what it shows between customers. */
export type ScreenSettings = Answer<"customer_screen.settings">;

let client: PosApi | null = null;

/** One register client for the display. As on the kitchen display, a 401 for the token in use un-pairs the screen. */
export function customerApi(): PosApi {
  client ??= createPosApi({
    getToken: () => useCustomerDisplayStore.getState().token,
    onUnauthenticated: (_response, sentWith) => {
      if (sentWith !== null && sentWith === useCustomerDisplayStore.getState().token) useCustomerDisplayStore.getState().unpair();
    },
  });
  return client;
}

export const getCustomerScreen = async (api: PosApi): Promise<CustomerScreen> => (await req(api.GET("/v1/customer-screen"))).data;
export const getScreenSettings = async (api: PosApi): Promise<ScreenSettings> => (await req(api.GET("/v1/customer-screen/settings"))).data;
