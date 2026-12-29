import { choose, mount, settle } from "../../test/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import { act } from "react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { Me } from "@/lib/api/types";
import type { Theme } from "@/lib/cookies";
import { UserMenu } from "./UserMenu";

const router = { refresh: () => {}, push: () => {}, replace: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} };
const menu = (theme: Theme) => (
  <AppRouterContext.Provider value={router as never}>
    <UserMenu me={{ name: "Ada", role: "admin" } as unknown as Me} theme={theme} />
  </AppRouterContext.Provider>
);
const shown = () => document.documentElement.dataset.theme;

/** A device whose light or dark setting the test changes. */
function device(dark: boolean) {
  const listeners = new Set<() => void>();
  const query = { matches: dark, addEventListener: (_: string, f: () => void) => listeners.add(f), removeEventListener: (_: string, f: () => void) => listeners.delete(f) };
  window.matchMedia = (() => query) as never;
  return { listeners, turn: (next: boolean) => act(async () => { query.matches = next; for (const f of listeners) f(); }) };
}

test("Theme: Dark is saved and shown; System follows the device, and Light stops following it", async () => {
  const saved: unknown[] = [];
  globalThis.fetch = (async (_: unknown, init?: RequestInit) => {
    saved.push(JSON.parse(String(init?.body)));
    return new Response("{}");
  }) as typeof fetch;
  const d = device(true);
  await mount(menu("day"));
  await settle();
  assert.equal(shown(), undefined, "Light on a dark device: Light is the default, not the device's setting");
  const trigger = () => document.querySelector<HTMLElement>('[aria-label^="Ada"]')!;

  await choose(trigger(), "Dark");
  assert.equal(shown(), "service");
  await choose(trigger(), "System");
  assert.equal(shown(), "service");
  await d.turn(false);
  assert.equal(shown(), undefined);
  await d.turn(true);
  assert.equal(shown(), "service");
  await choose(trigger(), "Light");
  assert.equal(shown(), undefined);
  assert.equal(d.listeners.size, 0);
  assert.deepEqual(saved, [{ theme: "service" }, { theme: "system" }, { theme: "day" }]);
});

test("System stays on the device's theme when the server's choice arrives after it", async () => {
  device(true);
  const { rerender } = await mount(menu("service"));
  await settle();
  // The refreshed layout takes Dark off <html> for System, as the server does not know the device.
  delete document.documentElement.dataset.theme;
  await rerender(menu("system"));
  await settle();
  assert.equal(shown(), "service");
});
