import { button, mount, press, settle, stubRegister } from "../../../test/dom";
import { act } from "react";
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { LocaleProvider, accentText } from "@sail/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { CompiledMenu, Station, WaitingServiceRequest } from "../api/types";
import { posKeys } from "../hooks/queries";
import { useStationStore } from "../state/station";
import { LockScreen } from "./LockScreen";

/**
 * The lock screen: the station's name is the largest text, the outlet second and the clock small; the brand's accent
 * fills the PIN dots and nothing else; guests' open requests are listed, newest first, with no action on them.
 */

const station = { id: "s-1", outlet_id: "o-1", brand_id: "b-1", name: "Front till", layout_id: null } as unknown as Station;

const request = (n: number, type = "call_staff"): WaitingServiceRequest => ({ id: `r-${n}`, table_name: String(n), type, created_at: `2026-11-13T12:${String(40 - n).padStart(2, "0")}:00.000Z` });

async function lockScreen({ accent = null, waiting = [], qc = new QueryClient({ defaultOptions: { queries: { retry: false } } }) }: { accent?: string | null; waiting?: WaitingServiceRequest[] | (() => WaitingServiceRequest[] | undefined); qc?: QueryClient } = {}) {
  // `waiting` as a function answers each poll in turn; undefined there is a failed poll (404).
  const answer = typeof waiting === "function" ? waiting : () => waiting;
  const sent = stubRegister((method, path) => {
    if (method !== "GET" || !path.endsWith("/v1/stations/service-requests")) return undefined;
    const rows = answer();
    return rows ? { data: rows, next_cursor: null } : undefined;
  });
  useStationStore.setState({ station, token: "station-token" });
  qc.setQueryData(posKeys.channelLink("o-1", "b-1"), { id: "l-1" });
  qc.setQueryData(posKeys.menu("l-1"), { brand: { id: "b-1", name: "Juniper Kitchen", accent_color: accent, logo_url: null }, outlet: { id: "o-1", name: "Juniper Kitchen · Quay", phone: null } } as unknown as CompiledMenu);
  const view = await mount(
    <QueryClientProvider client={qc}>
      <LocaleProvider settings={{ currency: "SGD", currencyExponent: 2, locale: "en-GB", timeZone: "UTC" }}>
        <LockScreen />
      </LocaleProvider>
    </QueryClientProvider>,
  );
  await settle(20);
  return { view, sent, qc, main: document.querySelector("main")! };
}

const px = (el: Element | null) => Number(/text-\[(\d+(?:\.\d+)?)px\]/.exec(el?.className ?? "")?.[1]);

test("the station's name is the largest text, the outlet's name second, the clock small and quiet", async () => {
  const { view } = await lockScreen();
  const heading = document.querySelector("h1")!;
  assert.equal(heading.textContent, "Front till");
  const outlet = [...document.querySelectorAll("p")].find((p) => p.textContent === "Juniper Kitchen · Quay")!;
  const clock = [...document.querySelectorAll("p")].find((p) => /^\d{2}:\d{2} · /.test(p.textContent ?? ""))!;
  assert.ok(outlet && clock);
  assert.ok(px(heading) > px(outlet), "station above outlet");
  assert.ok(px(outlet) > px(clock), "outlet above clock");
  assert.match(clock.className, /\btext-ink-2\b/);
  await view.unmount();
});

test("without an accent the screen sets none and the PIN dots stay ink", async () => {
  const { view, main } = await lockScreen();
  assert.equal(main.style.getPropertyValue("--brand-accent"), "");
  await press(button("1"));
  assert.equal(document.querySelectorAll("[data-accent-dot]").length, 0);
  assert.equal(document.querySelectorAll(".bg-ink").length, 1);
  await view.unmount();
});

test("with an accent, the filled PIN dots take it, as text-safe as the guest app's", async () => {
  const { view, main } = await lockScreen({ accent: "#f5d90a" });
  assert.equal(main.style.getPropertyValue("--brand-accent"), "#f5d90a");
  assert.equal(main.style.getPropertyValue("--brand-accent-text"), accentText("#f5d90a"));
  await press(button("1"));
  await press(button("2"));
  const dots = document.querySelectorAll("[data-accent-dot]");
  assert.equal(dots.length, 2);
  for (const d of dots) assert.match(d.className, /\bbg-brand-accent-text\b/);
  await view.unmount();
});

test("open requests are listed newest first, a few of them then a count, with nothing to press", async () => {
  const waiting = [request(1, "call_for_bill"), request(2), request(3, "water"), request(4), request(5), request(6)];
  const { view, sent } = await lockScreen({ waiting });
  assert.ok(sent.some((s) => s.path.endsWith("/v1/stations/service-requests")));
  const list = document.querySelector('ul[aria-label="Table requests"]')!;
  assert.ok(list);
  assert.deepEqual(
    [...list.querySelectorAll("li")].map((li) => li.textContent),
    ["Table 1 · Bill, please · 12:39", "Table 2 · Call staff · 12:38", "Table 3 · Water · 12:37", "Table 4 · Call staff · 12:36", "+2 more"],
  );
  assert.equal(list.querySelectorAll("button, a").length, 0);
  await view.unmount();
});

test("with no open requests there is no list", async () => {
  const { view } = await lockScreen();
  assert.equal(document.querySelector('ul[aria-label="Table requests"]'), null);
  await view.unmount();
});

const listed = () => [...document.querySelectorAll('ul[aria-label="Table requests"] li')].map((li) => li.textContent);
const polls = (sent: { path: string }[]) => sent.filter((s) => s.path.endsWith("/v1/stations/service-requests")).length;

test("a re-lock never shows the list from before it: a call answered while signed in does not flash back", async () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const first = await lockScreen({ qc, waiting: [request(1)] });
  assert.deepEqual(listed(), ["Table 1 · Call staff · 12:39"]);
  await first.view.unmount();
  // Signed in, the call is answered; locked again a moment later, the register has none open.
  const { view } = await lockScreen({ qc, waiting: [] });
  assert.deepEqual(listed(), []);
  await view.unmount();
});

test("a failed poll hides the list until one succeeds, with no banner", async () => {
  let fail = false;
  const { view, qc } = await lockScreen({ waiting: () => (fail ? undefined : [request(1)]) });
  assert.deepEqual(listed(), ["Table 1 · Call staff · 12:39"]);
  fail = true;
  await qc.refetchQueries({ queryKey: posKeys.waitingRequests("o-1") });
  await settle(20);
  assert.deepEqual(listed(), []);
  assert.equal(document.querySelector('[role="alert"]'), null);
  fail = false;
  await qc.refetchQueries({ queryKey: posKeys.waitingRequests("o-1") });
  await settle(20);
  assert.deepEqual(listed(), ["Table 1 · Call staff · 12:39"]);
  await view.unmount();
});

test("offline, the list goes; back online, it returns", async () => {
  const { view } = await lockScreen({ waiting: [request(1)] });
  assert.deepEqual(listed(), ["Table 1 · Call staff · 12:39"]);
  try {
    Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false });
    await act(() => window.dispatchEvent(new Event("offline")));
    assert.deepEqual(listed(), []);
    Object.defineProperty(navigator, "onLine", { configurable: true, get: () => true });
    await act(() => window.dispatchEvent(new Event("online")));
    await settle(20);
    assert.deepEqual(listed(), ["Table 1 · Call staff · 12:39"]);
  } finally {
    // The page's own value again (the prototype's getter).
    delete (navigator as { onLine?: boolean }).onLine;
  }
  await view.unmount();
});

test("the list is polled every 10 s while the screen is shown, and not at all once it goes", async () => {
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    const { view, sent } = await lockScreen({ waiting: [request(1)] });
    const atMount = polls(sent);
    assert.equal(atMount, 1);
    await act(async () => mock.timers.tick(10_000));
    await settle(20);
    assert.equal(polls(sent), 2);
    await view.unmount();
    await act(async () => mock.timers.tick(60_000));
    await settle(20);
    assert.equal(polls(sent), 2);
  } finally {
    mock.timers.reset();
  }
});
