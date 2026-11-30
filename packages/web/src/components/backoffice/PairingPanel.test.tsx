import assert from "node:assert/strict";
import { test } from "node:test";
import type { ReactNode } from "react";
import { LocaleProvider } from "@sail/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import type { Station } from "@/lib/api/types";
import { SessionProvider, type Session } from "@/lib/session-context";
import { PairingPanel } from "./PairingPanel";
import { SetupChecklist } from "./SetupChecklist";

const session = { me: { id: "me", role: "admin" }, merchant: {}, scope: {}, brands: [] } as unknown as Session;
function wrap(children: ReactNode, client = new QueryClient()) {
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <LocaleProvider settings={{ currency: "GBP", currencyExponent: 2, locale: "en-GB", timeZone: "Europe/London" }}>
        <SessionProvider value={session}>{children}</SessionProvider>
      </LocaleProvider>
    </QueryClientProvider>,
  );
}
const station = (over: Partial<Station>) => ({ id: "s1", outlet_id: "o1", name: "Pass", kind: "display", paired: false, paired_at: null, device_label: null, archived: false, ...over }) as unknown as Station;
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

test("the station's Pairing section names no device, for a till or a kitchen display", () => {
  for (const kind of ["pos", "display"] as const) {
    const html = text(wrap(<PairingPanel station={station({ kind })} />));
    assert.ok(html.includes(" Pair a device "), html);
    assert.doesNotMatch(html, /iPad|screen|tablet/i);
  }
});

test("a paired station says, before a code is asked for, that pairing a new device signs the current one out", () => {
  const html = text(wrap(<PairingPanel station={station({ paired: true, paired_at: "2026-11-29T10:00:00.000Z", device_label: "Pass screen" })} />));
  assert.ok(html.includes("Pairing a new device signs out Pass screen."), html);
  const unnamed = text(wrap(<PairingPanel station={station({ kind: "pos", paired: true, paired_at: "2026-11-29T10:00:00.000Z" })} />));
  assert.ok(unnamed.includes("Pairing a new device signs out the device paired now."), unnamed);
});

test("the set-up checklist's pairing step uses the words of the Pairing section and names no device", () => {
  const client = new QueryClient();
  for (const [key, data] of [[["setup", "products"], []], [["setup", "menus"], []], [["setup", "links", "o1"], []], [["setup", "staff"], []], [["setup", "shifts", "o1"], []], [["setup", "stations", "o1"], []]] as const) client.setQueryData([...key], data);
  const html = wrap(<SetupChecklist outletId="o1" tableCount={0} />, client);
  const step = html.match(/<li[^>]*>(?:(?!<\/li>).)*Pair a device(?:(?!<\/li>).)*<\/li>/)?.[0];
  assert.ok(step, html);
  assert.ok(text(step).includes("Pair a device as a POS"), text(step));
  assert.doesNotMatch(text(step), /iPad|screen|tablet/i);
});
