/** WCAG 2.x contrast, for the token tests and for text on a brand's accent. */

export type Rgb = { r: number; g: number; b: number };

const HEX_RE = /^#[0-9a-fA-F]{6}$/;

export function hexToRgb(hex: string): Rgb | null {
  if (!HEX_RE.test(hex)) return null;
  return { r: parseInt(hex.slice(1, 3), 16), g: parseInt(hex.slice(3, 5), 16), b: parseInt(hex.slice(5, 7), 16) };
}

function channel(c: number): number {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

export function luminance({ r, g, b }: Rgb): number {
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function contrastRatio(a: Rgb, b: Rgb): number {
  const la = luminance(a);
  const lb = luminance(b);
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

const WHITE: Rgb = { r: 255, g: 255, b: 255 };
const INK: Rgb = { r: 0x0d, g: 0x0d, b: 0x0d };

/**
 * The text colour for a label on a brand's accent: white or ink, whichever reads better, and black when neither
 * reaches 4.5:1. Black always does then: an accent too light for white text is at least 4.6:1 against black.
 * An invalid hex gets white, as the default accent is dark.
 */
export function onAccent(hex: string): "#ffffff" | "#0d0d0d" | "#000000" {
  const rgb = hexToRgb(hex);
  if (!rgb) return "#ffffff";
  const white = contrastRatio(rgb, WHITE);
  const ink = contrastRatio(rgb, INK);
  if (Math.max(white, ink) >= 4.5) return white >= ink ? "#ffffff" : "#0d0d0d";
  return "#000000";
}

/**
 * The accent as text on the guest sheet (white): the accent itself when it reaches 4.5:1 there, otherwise the
 * accent mixed toward black in small steps until it does. Black is 21:1 on white, so the walk always ends.
 * An invalid hex gets the default deep green.
 */
export function accentText(hex: string): string {
  const rgb = hexToRgb(hex);
  if (!rgb) return "#173527";
  for (let k = 0; k <= 100; k += 2) {
    const t = 1 - k / 100;
    const c = { r: Math.round(rgb.r * t), g: Math.round(rgb.g * t), b: Math.round(rgb.b * t) };
    if (contrastRatio(c, WHITE) >= 4.5) return `#${[c.r, c.g, c.b].map((n) => n.toString(16).padStart(2, "0")).join("")}`;
  }
  return "#000000";
}

/**
 * A brand's accent as inline custom properties: `--brand-accent`, `--on-brand-accent` (onAccent) and
 * `--brand-accent-text` (accentText). Set on the element that carries the brand (the guest page, the POS lock screen).
 * No accent, or one that is not `#rrggbb`, sets nothing, so the surface keeps its own defaults.
 */
export function brandAccentStyle(accent: string | null | undefined): Record<string, string> {
  if (!accent || !HEX_RE.test(accent)) return {};
  return { "--brand-accent": accent, "--on-brand-accent": onAccent(accent), "--brand-accent-text": accentText(accent) };
}

/** The text-bearing tokens of Day and Service (styles.css), which a brand's background is read against. */
export const THEME_TEXT = {
  day: { "--accent": "#173527", "--ink": "#0d0d0d", "--ink-2": "#5d5d5d", "--ink-3": "#6a6a6a", "--status-seated": "#2b6cb0", "--status-sent": "#8f6410", "--status-bill": "#9c3f78", "--status-paid": "#2a7448", "--status-alert": "#c2362b", "--agent": "#5b50c8" },
  service: { "--accent": "#7fc79a", "--ink": "#e9ece9", "--ink-2": "#b4bab5", "--ink-3": "#9aa19c", "--status-seated": "#86b0cf", "--status-sent": "#d6a85a", "--status-bill": "#e27ad8", "--status-paid": "#6fc88c", "--status-alert": "#f27a6c", "--agent": "#a99cff" },
} as const;

const toHex = (c: Rgb) => `#${[c.r, c.g, c.b].map((n) => n.toString(16).padStart(2, "0")).join("")}`;
/** `a` moved `t` of the way to `b`, in whole channels, so the contrast checked is the contrast drawn. */
const mix = (a: Rgb, b: Rgb, t: number): Rgb => ({ r: Math.round(a.r + (b.r - a.r) * t), g: Math.round(a.g + (b.g - a.g) * t), b: Math.round(a.b + (b.b - a.b) * t) });

/** `hex` as it is, or mixed toward `pole` in small steps until it reaches 4.5:1 on every ground. The pole always does. */
function readable(hex: string, grounds: Rgb[], pole: Rgb): string {
  const rgb = hexToRgb(hex)!;
  for (let k = 0; k <= 100; k += 2) {
    const c = mix(rgb, pole, k / 100);
    if (grounds.every((g) => contrastRatio(c, g) >= 4.5)) return toHex(c);
  }
  return toHex(pole);
}

/**
 * A brand's page background for the guest app. The foreground follows the background's luminance: Day's inks on a
 * light one, Service's on a dark one. The page and the sheets take the background; the fills
 * are it moved a step toward the foreground (or away from it, on a mid tone where that would cost the text its 4.5:1).
 * Each text token keeps its theme value where it reaches 4.5:1 on the page and the fills, and is otherwise moved toward
 * black or white until it does. An accent under 3:1 against the page (lost on it) gives its fill to the ink, with the
 * page colour as the label; the accent as text is moved like the other text. Null without a `#rrggbb` background, so
 * the guest app keeps its white page exactly.
 */
export function brandBackground(background: string | null | undefined, accent: string | null | undefined): { theme: "day" | "service"; style: Record<string, string> } | null {
  const bg = background ? hexToRgb(background) : null;
  if (!bg) return null;
  const black = { r: 0, g: 0, b: 0 };
  // Whichever of white and black reads better on it (one always reaches 4.5:1), and the theme of that polarity.
  const theme = contrastRatio(WHITE, bg) > contrastRatio(black, bg) ? "service" : "day";
  const [pole, away] = theme === "service" ? [WHITE, black] : [black, WHITE];
  const toward = contrastRatio(pole, mix(bg, pole, 0.08)) >= 4.5 ? pole : away;
  const fills = [mix(bg, toward, 0.05), mix(bg, toward, 0.08)];
  const grounds = [bg, ...fills];
  const style: Record<string, string> = { "--bg": toHex(bg), "--surface": toHex(bg), "--surface-2": toHex(fills[0]!), "--surface-3": toHex(fills[1]!) };
  for (const [token, hex] of Object.entries(THEME_TEXT[theme])) style[token] = readable(hex, grounds, pole);
  const ink = style["--ink"]!;
  // A control's edge and the switch's off track take the hint ink, which clears their 3:1 with room to spare.
  Object.assign(style, { "--primary": ink, "--on-primary": toHex(bg), "--focus": ink, "--line-input": style["--ink-3"]!, "--control-off": style["--ink-3"]! });
  const fill = accent && HEX_RE.test(accent) ? accent : "#0d0d0d";
  const lost = contrastRatio(hexToRgb(fill)!, bg) < 3;
  style["--brand-accent"] = lost ? ink : fill;
  style["--on-brand-accent"] = lost ? toHex(bg) : onAccent(fill);
  style["--brand-accent-text"] = readable(fill, grounds, pole);
  return { theme, style };
}
