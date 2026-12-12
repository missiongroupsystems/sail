import assert from "node:assert/strict";
import { test } from "node:test";
import type { Station } from "../api/types";
import { useStationStore } from "./station";
import { useThemeStore } from "./ui";

/* The lock screen's kept Service time is the last outlet's: a shared tablet re-paired elsewhere starts on the default. */

const station = { id: "s-1" } as unknown as Station;

test("unpairing clears the kept Service time", () => {
  useStationStore.getState().setPaired("token-a", station, "iPad");
  useThemeStore.getState().setServiceFrom("16:30");
  useStationStore.getState().unpair();
  assert.equal(useThemeStore.getState().serviceFrom, null);
});

test("a new pairing starts without a kept Service time", () => {
  useThemeStore.getState().setServiceFrom("16:30");
  useStationStore.getState().setPaired("token-b", station, "iPad");
  assert.equal(useThemeStore.getState().serviceFrom, null);
});
