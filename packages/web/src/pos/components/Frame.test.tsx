import assert from "node:assert/strict";
import { test } from "node:test";
import { LocaleProvider } from "@sail/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import type { PosContextValue } from "./PosContext";
import { PosProvider } from "./PosContext";
import { Frame } from "./Frame";

const pos = {
  station: { id: "s1", outlet_id: "o1", name: "Bar" },
  staff: {},
  outlet: null,
  menu: undefined,
  layout: undefined,
  floor: undefined,
  tablesById: new Map(),
  stationNames: new Map(),
  offline: false,
} as unknown as PosContextValue;

test("the POS bar sets the logo in its 136px slot (w-34), the name fitted to it", () => {
  const html = renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <LocaleProvider settings={{ currency: "GBP", currencyExponent: 2, locale: "en-GB", timeZone: "Europe/London" }}>
        <PosProvider value={pos}>
          <Frame>screen</Frame>
        </PosProvider>
      </LocaleProvider>
    </QueryClientProvider>,
  );
  // The logo's own tag and its first child: the slot's width on it, and the mark held at its size within.
  const logo = html.match(/<header[^>]*>(<span role="img" aria-label="Sail"[^>]*>)<span class="flex shrink-0"><svg/)?.[1];
  assert.ok(logo, "the bar starts with the fitted logo");
  assert.match(logo, / title="Sail" class="[^"]*\bw-34\b[^"]*"/);
});
