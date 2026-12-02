import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SectionRail } from "./SectionRail";

describe("SectionRail inside a folder (round 8, 2)", () => {
  const html = renderToStaticMarkup(<SectionRail items={[{ id: "burgers", label: "Burgers" }, { id: "drinks", label: "Drinks" }]} selectedId="burgers" onSelect={() => undefined} folder={{ label: "S8 Seasonal specials for the autumn menu", onBack: () => undefined }} />);
  it("shows the folder's whole name, wrapping, as the current row", () => {
    expect(html).toContain("S8 Seasonal specials for the autumn menu");
    expect(html).toMatch(/aria-label="Back from S8[^"]*" aria-current="page"/);
    expect(html).not.toMatch(/truncate">S8/);
  });
  it("leaves the page behind it unhighlighted", () => {
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
  });
});

describe("SectionRail rows", () => {
  const html = renderToStaticMarkup(<SectionRail items={[{ id: "a", label: "Weekend specials from the grill" }, { id: "b", label: "Weekend specials from the wok" }]} selectedId="a" onSelect={() => undefined} />);
  it("let a long name take two lines instead of cutting it after the words sections share", () => {
    expect(html).not.toMatch(/truncate">Weekend/);
    expect(html.match(/line-clamp-2[^"]*">Weekend specials from the/g)).toHaveLength(2);
  });
  it("name each section in full, as its accessible name and its title, where the clamp cuts it", () => {
    // The button's text is its accessible name, and nothing but the name: the clamp only hides it from sight.
    expect(html).toMatch(/<button(?![^>]*aria-label)[^>]*><span title="Weekend specials from the grill"[^>]*>Weekend specials from the grill<\/span><\/button>/);
    expect(html).toMatch(/<button(?![^>]*aria-label)[^>]*><span title="Weekend specials from the wok"[^>]*>Weekend specials from the wok<\/span><\/button>/);
  });
  it("show the whole name from 1180px, where the rail has the height, and keep two lines narrower", () => {
    expect(html.match(/line-clamp-2 [^"]*min-\[1180px\]:line-clamp-none/g)).toHaveLength(2);
  });
});
