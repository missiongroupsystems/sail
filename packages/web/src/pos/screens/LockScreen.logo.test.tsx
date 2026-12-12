import { mount, settle } from "../../../test/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import { act } from "react";
import { LocaleProvider } from "@sail/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { CompiledMenu, Station } from "../api/types";
import { posKeys } from "../hooks/queries";
import { useStationStore } from "../state/station";
import { LockScreen } from "./LockScreen";

/** The lock screen sets the brand's logo before the outlet's name, under the station's; without one, the outlet's name stands alone. */

// A logo with a size: the test DOM reads an image with no width as one that failed to load, as a browser does.
const LOGO = "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyMCIgaGVpZ2h0PSIyMCIvPg==";
const station = { id: "s-1", outlet_id: "o-1", brand_id: "b-1", name: "Front till", layout_id: null } as unknown as Station;

async function lockScreen(logo_url: string | null) {
  // No fetch leaves the test: the channel and the menu are already cached, as after the station's first start.
  globalThis.fetch = (async () => new Response("{}", { status: 404 })) as typeof fetch;
  useStationStore.setState({ station, token: "station-token" });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(posKeys.channelLink("o-1", "b-1"), { id: "l-1" });
  qc.setQueryData(posKeys.menu("l-1"), { brand: { id: "b-1", name: "Juniper Kitchen", accent_color: null, logo_url }, outlet: { id: "o-1", name: "Juniper Kitchen · Quay", phone: null } } as unknown as CompiledMenu);
  const view = await mount(
    <QueryClientProvider client={qc}>
      <LocaleProvider settings={{ currency: "SGD", currencyExponent: 2, locale: "en-GB", timeZone: "UTC" }}>
        <LockScreen />
      </LocaleProvider>
    </QueryClientProvider>,
  );
  await settle(20);
  // The outlet's name: the line under the station's name.
  const heading = [...document.querySelectorAll("p")].find((p) => p.textContent === "Juniper Kitchen · Quay")!;
  return { view, heading };
}

test("with a logo, it sits beside the outlet's name", async () => {
  const { view, heading } = await lockScreen(LOGO);
  assert.equal(heading.textContent, "Juniper Kitchen · Quay");
  const logo = heading.parentElement!.querySelector("img[data-brand-logo]");
  assert.equal(logo?.getAttribute("src"), LOGO);
  assert.equal(heading.previousElementSibling, logo);
  await view.unmount();
});

test("without one, the outlet's name stands alone under the station's", async () => {
  const { view, heading } = await lockScreen(null);
  assert.equal(heading.textContent, "Juniper Kitchen · Quay");
  assert.equal(document.querySelectorAll("img[data-brand-logo]").length, 0);
  assert.match(heading.className, /\bmt-1\.5\b/, "the line keeps its own top margin");
  assert.equal(heading.parentElement!.tagName, "SECTION");
  assert.equal(heading.previousElementSibling?.textContent, "Front till");
  await view.unmount();
});

test("a logo that fails to load leaves nothing behind, never a broken image", async () => {
  // Decodes in the test DOM, so it is on the page when its error event fires; the test DOM reads an address it does not
  // load as already failed when it mounts.
  const { view, heading } = await lockScreen("data:image/gif;base64,R0lGODlhAQABAAAAACw=");
  const logo = document.querySelector("img[data-brand-logo]");
  assert.ok(logo);
  await act(async () => void logo.dispatchEvent(new Event("error")));
  assert.equal(document.querySelectorAll("img[data-brand-logo]").length, 0);
  assert.equal(heading.textContent, "Juniper Kitchen · Quay");
  await view.unmount();
});
