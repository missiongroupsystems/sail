import { brandAccentStyle, brandBackground } from "@sail/ui";
import type { CSSProperties } from "react";
import { displayFontVariable } from "./display-fonts";
import type { Brand } from "./types";

/**
 * Brand theming: the accent, the background, the display font and the logo arrive
 * with the channel link's menu and become custom properties on the element
 * that carries `data-brand`. Controls keep Sail's shape; only these change.
 */

/** Inline custom properties for the brand; tokens without a brand value fall back to the guest defaults. */
export function brandStyle(brand: Pick<Brand, "accent_color" | "background_color" | "display_font"> | null | undefined): CSSProperties {
  const style: Record<string, string> = { ...brandAccentStyle(brand?.accent_color), ...brandBackground(brand?.background_color, brand?.accent_color)?.style };
  const fontVar = displayFontVariable(brand?.display_font);
  if (fontVar) style["--brand-display-font"] = `var(${fontVar}), var(--font-sans)`;
  return style as CSSProperties;
}

/** The theme the brand's background reads in (Service on a dark one); null keeps the guest app's own. */
export function brandTheme(brand: Pick<Brand, "accent_color" | "background_color"> | null | undefined): "day" | "service" | null {
  return brandBackground(brand?.background_color, brand?.accent_color)?.theme ?? null;
}
