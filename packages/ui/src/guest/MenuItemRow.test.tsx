import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LocaleProvider } from "../lib/locale";
import { MenuItemRow } from "./MenuItemRow";

const row = (unavailableLabel?: string) =>
  renderToStaticMarkup(
    <LocaleProvider settings={{ currency: "SGD", currencyExponent: 2, locale: "en-GB", timeZone: "UTC" }}>
      <MenuItemRow name="Kaya toast" price={450} state="unavailable" unavailableLabel={unavailableLabel} />
    </LocaleProvider>,
  );

describe("an unavailable menu item row with no reason shown", () => {
  it("gives a screen reader the caller's words", () => {
    expect(row("Off the menu for now")).toContain('<span class="sr-only">Off the menu for now</span>');
  });
  it("says it is not available right now when the caller gives none", () => {
    expect(row()).toContain('<span class="sr-only">Not available right now</span>');
  });
});
