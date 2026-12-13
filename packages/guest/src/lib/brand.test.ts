import { brandAccentStyle, brandBackground } from "@sail/ui";
import { describe, expect, it } from "vitest";
import { brandStyle, brandTheme } from "./brand";

// The guest page's brand tokens: a brand without a background keeps today's look exactly; one with a background
// gets the tokens and theme derived from it (packages/ui contrast.test.ts checks what they read at).
describe("brandStyle", () => {
  it("without a background sets the accent tokens only, as before, and no theme", () => {
    expect(brandStyle({ accent_color: "#B4235E", background_color: null, display_font: null })).toEqual(brandAccentStyle("#B4235E"));
    expect(brandStyle({ accent_color: null, background_color: null, display_font: null })).toEqual({});
    expect(brandTheme({ accent_color: "#B4235E", background_color: null })).toBeNull();
  });

  it("with a background sets the page, the inks and the accent read against it, and its theme", () => {
    for (const [background_color, theme] of [["#F6F1E7", "day"], ["#14213D", "service"], ["#FFFFFF", "day"]] as const) {
      const style = brandStyle({ accent_color: "#B4235E", background_color, display_font: null }) as Record<string, string>;
      expect(style).toEqual({ ...brandAccentStyle("#B4235E"), ...brandBackground(background_color, "#B4235E")!.style });
      expect(style["--bg"]).toBe(background_color.toLowerCase());
      expect(style["--surface"]).toBe(background_color.toLowerCase());
      expect(brandTheme({ accent_color: "#B4235E", background_color })).toBe(theme);
    }
  });

  it("with a background the page cannot keep its text hierarchy on (refused by the register) keeps the white page", () => {
    expect(brandStyle({ accent_color: "#B4235E", background_color: "#777777", display_font: null })).toEqual(brandAccentStyle("#B4235E"));
    expect(brandTheme({ accent_color: "#B4235E", background_color: "#777777" })).toBeNull();
  });
});
