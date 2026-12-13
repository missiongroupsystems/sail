import { brandAccentStyle, brandBackground } from "@sail/ui";
import { useEffect, type CSSProperties } from "react";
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

/**
 * The brand on the root element, so sheets rendered in a portal get it too: `data-brand`, its tokens, the Service theme
 * on a dark background, and the phone's browser bar (theme-color) in the page colour. All undone when it goes.
 */
export function useBrandRoot(brand: Pick<Brand, "id" | "accent_color" | "background_color" | "display_font"> | null | undefined) {
  const id = brand?.id ?? null;
  const accent_color = brand?.accent_color ?? null;
  const background_color = brand?.background_color ?? null;
  const display_font = brand?.display_font ?? null;
  useEffect(() => {
    if (!id) return;
    const root = document.documentElement;
    const style = brandStyle({ accent_color, background_color, display_font }) as Record<string, string>;
    const theme = brandTheme({ accent_color, background_color });
    root.dataset.brand = id;
    if (theme === "service") root.dataset.theme = theme;
    for (const [k, v] of Object.entries(style)) root.style.setProperty(k, v);
    // The browser bar: the meta is looked up each time, never held, and made (then removed) where the page has none.
    const bar = () => document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    const page = style["--bg"];
    const was = page ? (bar()?.content ?? null) : undefined;
    if (page) {
      const meta = bar() ?? document.head.appendChild(Object.assign(document.createElement("meta"), { name: "theme-color" }));
      meta.content = page;
    }
    return () => {
      delete root.dataset.brand;
      delete root.dataset.theme;
      for (const k of Object.keys(style)) root.style.removeProperty(k);
      if (was === null) bar()?.remove();
      else if (was !== undefined) bar()?.setAttribute("content", was);
    };
  }, [id, accent_color, background_color, display_font]);
}
