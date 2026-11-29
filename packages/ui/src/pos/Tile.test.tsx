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
  it("leaves a tile without required choices exactly as it was", () => {
    expect(tile({ needsChoice: false })).toBe(tile({}));
    expect(tile({})).toMatchInlineSnapshot(`"<button class="press pos-touch relative flex h-24 w-full max-w-[136px] shrink-0 flex-col overflow-hidden rounded-tile border border-rule bg-surface text-left outline-none transition-[background-color,border-color,transform] duration-[120ms] data-[hovered]:border-rule-strong data-[pressed]:scale-[0.97] data-[pressed]:bg-surface-2 data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-2 data-[focus-visible]:outline-focus" data-rac="" type="button" tabindex="0" data-react-aria-pressable="true" aria-label="Garden salad, $9.50" id="react-aria-_R_0_"><span class="flex min-h-0 flex-1 flex-col justify-between px-3 pt-3 pb-2.5"><span class="line-clamp-2 text-line leading-[1.25] font-medium [overflow-wrap:anywhere] hyphens-manual text-ink"><span class="block">Garden salad</span></span><span class="flex items-end justify-between gap-2"><span class="flex min-w-0 items-center gap-1.5"><span aria-hidden="true" class="size-2 shrink-0 rounded-full" style="background-color:var(--tile-olive)"></span><span class="tabular text-[14px] text-ink-2">$9.50</span></span></span></span></button>"`);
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
