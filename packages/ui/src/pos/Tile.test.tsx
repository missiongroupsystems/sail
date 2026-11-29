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
  // The foot of a 136px tile has room for the price and one more thing. Stock and approval matter more than the mark,
  // so the mark gives way to either; the accessible name still says the item needs a choice.
  for (const [name, props, shown] of [
    ["a few left", { capRemaining: 3 }, ["· 3 left"]],
    ["an approval", { restrictedTo: "Manager" }, ["Manager approval"]],
    ["a few left and an approval", { capRemaining: 3, restrictedTo: "Manager" }, ["· 3 left", "Manager approval"]],
  ] as const) {
    it(`gives the mark up to ${name}, which is shown whole`, () => {
      const html = tile({ needsChoice: true, ...props });
      expect(html).not.toContain("lucide-ellipsis");
      for (const text of shown) expect(html).toContain(`>${text}</span>`);
      expect(html).toMatch(/aria-label="Garden salad, \$9\.50, needs a choice, /);
    });
  }
});

describe("tileHyphens (final review B-P15)", () => {
  it("breaks between short words and hyphenates only a word too long for a line", () => {
    expect(tileHyphens("Garden salad")).toBe("hyphens-manual");
    expect(tileHyphens("Mee Goreng")).toBe("hyphens-manual");
    expect(tileHyphens("Supercalifragilistic")).toBe("hyphens-auto");
    expect(tileHyphens("Cheeseburger deluxe")).toBe("hyphens-auto");
  });
});
