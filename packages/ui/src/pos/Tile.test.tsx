import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FolderTile, Tile, TileView, tileHyphens } from "./Tile";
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

describe("Tile with a price too long to share its row with \"3 left\"", () => {
  // The tile measures its price row in the browser (tile-prices.extension.spec.ts); these are the two layouts it picks between.
  const view = (props: Partial<Parameters<typeof TileView>[0]>) =>
    renderToStaticMarkup(
      <LocaleProvider settings={settings}>
        <TileView label="Laksa lemak" priceCents={123450} colour="olive" onPress={() => undefined} capRemaining={3} {...props} />
      </LocaleProvider>,
    );
  it("draws the count beside the price until the row is measured, as the server renders it", () => {
    expect(tile({ priceCents: 123450, capRemaining: 3 })).toContain(">· 3 left</span>");
    expect(tile({ priceCents: 123450, capRemaining: 3 })).not.toContain("line-clamp-1");
  });
  it("puts \"3 left\" on the row above the price, whole, and gives the name one line", () => {
    const html = view({ stockAbove: true });
    expect(html).not.toContain("· 3 left");
    expect(html).toMatch(/whitespace-nowrap text-status-sent tabular">3 left<\/span>(?:(?!3 left).)*\$1,234\.50/);
    expect(html).toContain("line-clamp-1");
    expect(html).toContain('aria-label="Laksa lemak, $1,234.50, 3 left"');
  });
  it("beside the count an approval shows its key alone; the accessible name still names the role", () => {
    const html = view({ stockAbove: true, restrictedTo: "Manager" });
    expect(html).toMatch(/lucide-key-round(?:(?!<\/span>).)*<\/svg><\/span><span[^>]*>3 left<\/span>/);
    expect(html).not.toMatch(/>Manager</);
    expect(html).toContain("needs Manager approval");
    expect(view({ stockAbove: false, restrictedTo: "Manager" })).toMatch(/>Manager<\/span>/);
  });
  it("brings the needs-a-choice mark back beside the price once the count has moved up", () => {
    expect(view({ stockAbove: true, needsChoice: true })).toMatch(/\$1,234\.50<\/span><svg[^>]*lucide-ellipsis/);
    expect(view({ stockAbove: false, needsChoice: true })).not.toContain("lucide-ellipsis");
  });
  it("leaves the needs-a-choice mark out of a row too narrow for it; the accessible name still says it", () => {
    for (const props of [{ capRemaining: 9 }, { stockAbove: true }]) {
      const html = view({ ...props, needsChoice: true, choiceGivesWay: true });
      expect(html).not.toContain("lucide-ellipsis");
      expect(html).toContain("needs a choice");
    }
    expect(view({ capRemaining: 9, needsChoice: true })).toContain("lucide-ellipsis");
  });
  it("changes nothing on a sold-out tile or one with plenty left", () => {
    expect(view({ stockAbove: true, soldOut: true })).toBe(view({ stockAbove: false, soldOut: true }));
    expect(view({ stockAbove: true, capRemaining: 9 })).toBe(view({ stockAbove: false, capRemaining: 9 }));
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
