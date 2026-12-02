import assert from "node:assert/strict";
import { test } from "node:test";
import type { Station } from "@/pos/api/types";
import { kdsApi } from "./api";
import { useDisplayStore } from "./state";

/** The display un-pairs on a 401 only for the token it is using now. */

const unpaired = () => new Response(JSON.stringify({ code: "unauthenticated", message: "This station is no longer paired", details: { reason: "station_unpaired" } }), { status: 401, headers: { "content-type": "application/json" } });

function heldRegister() {
  const waiting: ((r: Response) => void)[] = [];
  globalThis.fetch = (() => new Promise<Response>((resolve) => waiting.push(resolve))) as typeof fetch;
  return { answer: (r: Response) => waiting.shift()!(r), get count() { return waiting.length; } };
}
const until = async (ok: () => boolean = () => false) => {
  for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setImmediate(r));
};
const station = { id: "d-1" } as unknown as Station;

test("a 401 for a read sent before the display was paired again leaves the new pairing", async () => {
  const register = heldRegister();
  useDisplayStore.getState().setPaired("display-old", station);
  const read = kdsApi().GET("/v1/merchant");
  await until(() => register.count === 1);
  useDisplayStore.getState().unpair();
  useDisplayStore.getState().setPaired("display-new", station);
  register.answer(unpaired());
  await read.catch(() => null);
  await until();
  assert.equal(useDisplayStore.getState().token, "display-new");
});

test("a 401 for the token in use un-pairs the display", async () => {
  const register = heldRegister();
  useDisplayStore.getState().setPaired("display-now", station);
  const read = kdsApi().GET("/v1/merchant");
  await until(() => register.count === 1);
  register.answer(unpaired());
  await read.catch(() => null);
  await until(() => useDisplayStore.getState().token === null);
  assert.equal(useDisplayStore.getState().token, null);
});
