import assert from "node:assert/strict";
import { test } from "node:test";

/*
 * A station is Day unless someone on it chose otherwise: a fresh one at 20:00 is Day, the "auto" every station was
 * given before version 1 becomes Day once, an explicit Service survives, and Auto chosen after the upgrade follows the
 * outlet's schedule. The store is read through a stand-in localStorage, as a browser's would be.
 */

const saved = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    getItem: (k: string) => saved.get(k) ?? null,
    setItem: (k: string, v: string) => void saved.set(k, v),
    removeItem: (k: string) => void saved.delete(k),
  },
});
const { useThemeStore } = await import("./ui");
const { effectiveTheme } = await import("../lib/theme");

const SG = "Asia/Singapore";
const at8pm = new Date("2026-12-15T12:00:00Z"); // 20:00 in Singapore
const atNoon = new Date("2026-12-15T04:00:00Z"); // 12:00 in Singapore

async function upgradeFrom(state: object, version: number) {
  saved.set("sail.pos.theme", JSON.stringify({ state, version }));
  await useThemeStore.persist.rehydrate();
  return useThemeStore.getState();
}

test("a fresh station at 20:00 outlet time is Day", () => {
  const { mode, serviceFrom } = useThemeStore.getInitialState();
  assert.equal(mode, "day");
  assert.equal(effectiveTheme(mode, serviceFrom, SG, at8pm), "day");
});

test("a stored auto from the old version becomes Day, keeping the outlet's Service time", async () => {
  const s = await upgradeFrom({ mode: "auto", serviceFrom: "17:00" }, 0);
  assert.equal(s.mode, "day");
  assert.equal(s.serviceFrom, "17:00");
  assert.equal(effectiveTheme(s.mode, s.serviceFrom, SG, at8pm), "day");
  assert.equal(JSON.parse(saved.get("sail.pos.theme")!).version, 1);
});

test("an explicit Service survives the upgrade", async () => {
  const s = await upgradeFrom({ mode: "service", serviceFrom: null }, 0);
  assert.equal(s.mode, "service");
  assert.equal(effectiveTheme(s.mode, s.serviceFrom, SG, atNoon), "service");
});

test("Auto chosen after the upgrade sticks and follows the schedule", async () => {
  await upgradeFrom({ mode: "day", serviceFrom: null }, 1);
  useThemeStore.getState().setMode("auto");
  const s = await upgradeFrom(JSON.parse(saved.get("sail.pos.theme")!).state, 1);
  assert.equal(s.mode, "auto");
  assert.equal(effectiveTheme(s.mode, s.serviceFrom, SG, at8pm), "service");
  assert.equal(effectiveTheme(s.mode, s.serviceFrom, SG, atNoon), "day");
  assert.equal(effectiveTheme(s.mode, "21:00", SG, at8pm), "day");
});
