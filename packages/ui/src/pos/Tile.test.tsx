import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FolderTile, Tile, tileHyphens } from "./Tile";
import { LocaleProvider } from "../lib/locale";

const settings = { currency: "USD", currencyExponent: 2, locale: "en-US", timeZone: "America/New_York" };
const tile = (props: Partial<Parameters<typeof Tile>[0]>) =>
  renderToStaticMarkup(
    <LocaleProvider settings={settings}>
      <Tile label="Garden salad" priceCents={950} colour="olive" onPress={() => undefined} {...props} />
    </LocaleProvider>,
  );

describe("Tile states (final review B-P11, round 8)", () => {
  it("a sold-out tile says so in place of the price, with nothing drawn over it", () => {
    const html = tile({ soldOut: true });
    expect(html).toContain("Sold out");
    expect(html).not.toContain("$9.50");
    expect(html).not.toContain("inset-0");
  });
  it("shows the count badge and the items left together", () => {
    const html = tile({ onOrder: 12, capRemaining: 5 });
    expect(html).toContain(">12</span>");
    expect(html).toMatch(/text-status-sent tabular">· 5 left/);
  });
  it("a folder of one says 1 item", () => {
    const html = renderToStaticMarkup(<FolderTile label="Hot" colour="teal" count={1} onPress={() => undefined} />);
    expect(html).toContain("1 item<");
    expect(html).toContain("with 1 item");
  });
});

describe("Tile for an item that needs a choice", () => {
  it("shows a quiet mark after the price, and says so to a screen reader", () => {
    const html = tile({ needsChoice: true });
    expect(html).toContain('aria-label="Garden salad, $9.50, needs a choice"');
    expect(html).toMatch(/\$9\.50<\/span><svg[^>]*lucide-ellipsis[^>]*text-ink-3/);
  });
  it("leaves a tile without required choices exactly as it was: no mark, nothing said of a choice", () => {
    expect(tile({ needsChoice: false })).toBe(tile({}));
    const html = tile({});
    expect(html).not.toContain("lucide-ellipsis");
    expect(html).not.toContain("<svg");
    expect(html).not.toContain("needs a choice");
    expect(html).toContain('aria-label="Garden salad, $9.50"');
  });
  // The price row of a 136px tile has room for the price and one more thing: "3 left" matters more, so the mark gives
  // way to it. The accessible name still says the item needs a choice.
  it("gives the mark up to a few left, which is shown whole", () => {
    const html = tile({ needsChoice: true, capRemaining: 3 });
    expect(html).not.toContain("lucide-ellipsis");
    expect(html).toMatch(/whitespace-nowrap text-status-sent tabular">· 3 left<\/span>/);
    expect(html).toContain('aria-label="Garden salad, $9.50, needs a choice, 3 left"');
  });
});

describe("Tile for an item that needs an approval", () => {
  // Beside the price the approval was cut on every tile ("Manag…"): it has a row of its own, the key and the role, and
  // the name takes one line so the tile keeps its height.
  it("shows the key and the role on a row of its own, whole, above the price and \"3 left\"", () => {
    const html = tile({ needsChoice: true, capRemaining: 3, restrictedTo: "Manager" });
    expect(html).toMatch(/whitespace-nowrap text-status-bill">(?:(?!<\/span>).)*lucide-key-round(?:(?!approval).)*Manager<\/span>/);
    expect(html).not.toContain("truncate");
    expect(html).toContain("line-clamp-1");
    expect(html).toContain(">· 3 left</span>");
    expect(html).toContain('aria-label="Garden salad, $9.50, needs a choice, 3 left, needs Manager approval"');
  });
  it("keeps the mark beside the price when only an approval is shown", () => {
    const html = tile({ needsChoice: true, restrictedTo: "Manager" });
    expect(html).toMatch(/\$9\.50<\/span><svg[^>]*lucide-ellipsis/);
  });
  it("leaves a name two lines on a tile without an approval", () => {
    expect(tile({})).toContain("line-clamp-2");
    expect(tile({})).not.toContain("line-clamp-1");
  });
});

describe("tileHyphens (final review B-P15)", () => {
  it("breaks between short words and hyphenates only a word too long for a line", () => {
    expect(tileHyphens("Garden salad")).toBe("hyphens-manual");
    expect(tileHyphens("Mee Goreng")).toBe("hyphens-manual");
    expect(tileHyphens("Supercalifragilistic")).toBe("hyphens-auto");
    expect(tileHyphens("Cheeseburger deluxe")).toBe("hyphens-auto");
  });
});
