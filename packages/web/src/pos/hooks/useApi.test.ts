import assert from "node:assert/strict";
import { test } from "node:test";
import type { Station } from "../api/types";
import { NOT_PAIRED, posApi } from "./useApi";
import { useSessionStore } from "../state/session";
import { useStationStore } from "../state/station";
import { lockStation } from "../lib/lock";
import type { Staff } from "../api/types";

/** A 401 is about the token its request was sent with: a read still on the wire when this iPad let that token go says nothing about the iPad now. */

const unpaired = () => new Response(JSON.stringify({ code: "unauthenticated", message: "This station is no longer paired", details: { reason: "station_unpaired" } }), { status: 401, headers: { "content-type": "application/json" } });

/** Every request waits until the test answers it. */
function heldRegister() {
  const waiting: ((r: Response) => void)[] = [];
  globalThis.fetch = (() => new Promise<Response>((resolve) => waiting.push(resolve))) as typeof fetch;
  return { answer: (r: Response) => waiting.shift()!(r), get count() { return waiting.length; } };
}

/** Lets the event loop run until `ok` holds, or the queued callbacks (the 401's body read) have all run. */
const until = async (ok: () => boolean = () => false) => {
  for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setImmediate(r));
};

test("a read sent with the station token, answered 401 after this iPad unpaired itself, leaves the pairing screen without 'no longer paired'", async () => {
  const register = heldRegister();
  useSessionStore.getState().lock(null);
  useStationStore.getState().setPaired("station-token", { id: "s-1" } as unknown as Station, "iPad");
  const read = posApi().GET("/v1/merchant");
  await until(() => register.count === 1);
  // The person pressed Unpair: the register ended the pairing, and the iPad let its token go.
  useStationStore.getState().unpair();
  register.answer(unpaired());
  await read.catch(() => null);
  await until();
  assert.equal(useSessionStore.getState().lockNote, null);
});

test("a read answered 401 station_unpaired for the token in use still goes to pairing and says so", async () => {
  const register = heldRegister();
  useSessionStore.getState().lock(null);
  useStationStore.getState().setPaired("station-token-2", { id: "s-1" } as unknown as Station, "iPad");
  const read = posApi().GET("/v1/merchant");
  await until(() => register.count === 1);
  register.answer(unpaired());
  await read.catch(() => null);
  await until(() => useStationStore.getState().token === null);
  assert.equal(useStationStore.getState().token, null);
  assert.equal(useSessionStore.getState().lockNote, NOT_PAIRED);
});

const ended = () => new Response(JSON.stringify({ code: "unauthenticated", message: "Your PIN session has ended" }), { status: 401, headers: { "content-type": "application/json" } });
const staff = { id: "st-1" } as unknown as Staff;

test("a lock ends the PIN session with its old token; answered station_unpaired (another iPad paired the station), the iPad goes to pairing", async () => {
  const register = heldRegister();
  useStationStore.getState().setPaired("station-token-3", { id: "s-1" } as unknown as Station, "iPad");
  useSessionStore.getState().signIn("pin-token-3", staff, 900);
  const locking = lockStation(posApi(), null);
  await until(() => register.count === 1);
  register.answer(unpaired());
  await locking;
  await until(() => useStationStore.getState().token === null);
  assert.equal(useStationStore.getState().token, null);
  assert.equal(useSessionStore.getState().lockNote, NOT_PAIRED);
});

test("locked, then unpaired by the person: a late 401 station_unpaired for the old PIN token says nothing", async () => {
  const register = heldRegister();
  useStationStore.getState().setPaired("station-token-4", { id: "s-1" } as unknown as Station, "iPad");
  useSessionStore.getState().signIn("pin-token-4", staff, 900);
  const locking = lockStation(posApi(), null);
  await until(() => register.count === 1);
  useStationStore.getState().unpair();
  register.answer(unpaired());
  await locking;
  await until();
  assert.equal(useSessionStore.getState().lockNote, null);
});

test("locked, then the person paired again: a late 401 station_unpaired for the old pairing's PIN token leaves the new pairing", async () => {
  const register = heldRegister();
  useStationStore.getState().setPaired("station-token-5", { id: "s-1" } as unknown as Station, "iPad");
  useSessionStore.getState().signIn("pin-token-5", staff, 900);
  const locking = lockStation(posApi(), null);
  await until(() => register.count === 1);
  useStationStore.getState().unpair();
  useStationStore.getState().setPaired("station-token-6", { id: "s-1" } as unknown as Station, "iPad");
  register.answer(unpaired());
  await locking;
  await until();
  assert.equal(useStationStore.getState().token, "station-token-6");
  assert.equal(useSessionStore.getState().lockNote, null);
});

test("a 401 for the PIN token in use locks and keeps the station paired", async () => {
  const register = heldRegister();
  useStationStore.getState().setPaired("station-token-7", { id: "s-1" } as unknown as Station, "iPad");
  useSessionStore.getState().signIn("pin-token-7", staff, 900);
  const read = posApi().GET("/v1/merchant");
  await until(() => register.count === 1);
  register.answer(ended());
  await read.catch(() => null);
  await until(() => useSessionStore.getState().token === null);
  assert.equal(useSessionStore.getState().lockNote, "Your session ended. Sign in again.");
  assert.equal(useStationStore.getState().token, "station-token-7");
});
