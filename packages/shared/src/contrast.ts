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

/** The text-bearing tokens of Day and Service (ui styles.css), which a brand's background is read against. */
export const THEME_TEXT = {
  day: { "--accent": "#173527", "--ink": "#0d0d0d", "--ink-2": "#5d5d5d", "--ink-3": "#6a6a6a", "--status-seated": "#2b6cb0", "--status-sent": "#8f6410", "--status-bill": "#9c3f78", "--status-paid": "#2a7448", "--status-alert": "#c2362b", "--agent": "#5b50c8", "--ink-disabled": "#b4b4b4" },
  service: { "--accent": "#7fc79a", "--ink": "#e9ece9", "--ink-2": "#b4bab5", "--ink-3": "#9aa19c", "--status-seated": "#86b0cf", "--status-sent": "#d6a85a", "--status-bill": "#e27ad8", "--status-paid": "#6fc88c", "--status-alert": "#f27a6c", "--agent": "#a99cff", "--ink-disabled": "#858c87" },
} as const;

/**
 * Day's quiet tokens on its white sheet (ui styles.css): a brand's page keeps each at least as visible as Day does.
 * The disabled label is measured on surface-2; the sent tint is the least visible of Day's tints.
 */
export const DAY_QUIET = { surface: "#ffffff", "--surface-2": "#f4f4f4", "--status-sent-tint": "#fbf3df" } as const;
/** Day's and Service's lines: their ink at these alphas (ui styles.css). */
export const THEME_LINES = {
  day: { ink: "#111413", "--line-subtle": 0.06, "--line": 0.1, "--line-strong": 0.14, "--line-dashed": 0.16 },
  service: { ink: "#ffffff", "--line-subtle": 0.08, "--line": 0.12, "--line-strong": 0.18, "--line-dashed": 0.2 },
} as const;

/** Text on the page and its fills; the main ink on the page; each step down the inks (ink, ink-2, ink-3) on the page loses at least this share. */
export const TEXT_MIN = 4.5;
export const INK_MIN = 7;
export const INK_STEP = 1.15;
/**
 * An error or a warning stays red or amber: it may move toward black or white only while its hue stays within
 * STATUS_HUE_TOLERANCE degrees of the theme's and it keeps at least STATUS_HUE_KEEP of its colourfulness.
 */
export const STATUS_HUE_TOLERANCE = 10;
export const STATUS_HUE_KEEP = 0.3;

/** A colour's hue angle in degrees (0 red, 120 green, 240 blue). */
export function hueAngle({ r, g, b }: Rgb): number {
  return (Math.atan2(Math.sqrt(3) * (g - b), 2 * r - g - b) * 180) / Math.PI;
}
/** A colour's colourfulness: its widest channel less its narrowest. */
export function chroma({ r, g, b }: Rgb): number {
  return Math.max(r, g, b) - Math.min(r, g, b);
}

/** Refusal wording for a background the guest page cannot keep its text hierarchy on (back office and server). */
export const BACKGROUND_PROBLEM = "Pick a lighter or darker colour so text stays readable.";

const BLACK: Rgb = { r: 0, g: 0, b: 0 };
const toHex = (c: Rgb) => `#${[c.r, c.g, c.b].map((n) => n.toString(16).padStart(2, "0")).join("")}`;
/** `a` moved `t` of the way to `b`, in whole channels, so the contrast checked is the contrast drawn. */
const mix = (a: Rgb, b: Rgb, t: number): Rgb => ({ r: Math.round(a.r + (b.r - a.r) * t), g: Math.round(a.g + (b.g - a.g) * t), b: Math.round(a.b + (b.b - a.b) * t) });

/**
 * `hex` mixed toward `pole` in 1% steps until it reaches its target on every ground (a number for all of them, or
 * one per ground); null if it cannot, or if `keeps` fails first.
 */
function reach(hex: string, target: number | number[], grounds: Rgb[], pole: Rgb, keeps: (c: Rgb) => boolean = () => true): Rgb | null {
  const rgb = hexToRgb(hex)!;
  const targets = typeof target === "number" ? grounds.map(() => target) : target;
  for (let k = 0; k <= 100; k++) {
    const c = mix(rgb, pole, k / 100);
    if (!keeps(c)) return null;
    if (grounds.every((g, i) => contrastRatio(c, g) >= targets[i]!)) return c;
  }
  return null;
}

/** Whether `c` is still recognisably `was`: its hue within STATUS_HUE_TOLERANCE, at least STATUS_HUE_KEEP of its colourfulness. */
function keepsHue(was: Rgb): (c: Rgb) => boolean {
  return (c) => {
    const d = Math.abs(hueAngle(c) - hueAngle(was)) % 360;
    return Math.min(d, 360 - d) <= STATUS_HUE_TOLERANCE && chroma(c) >= chroma(was) * STATUS_HUE_KEEP;
  };
}

const DAY_WHITE = hexToRgb(DAY_QUIET.surface)!;
/** What a brand's page must at least match: Day's quiet tokens as they read on its white sheet. */
export const QUIET_MIN = {
  disabled: contrastRatio(hexToRgb(THEME_TEXT.day["--ink-disabled"])!, hexToRgb(DAY_QUIET["--surface-2"])!),
  tint: contrastRatio(hexToRgb(DAY_QUIET["--status-sent-tint"])!, DAY_WHITE),
  ...Object.fromEntries((["--line-subtle", "--line", "--line-strong", "--line-dashed"] as const).map((t) => [t, contrastRatio(mix(DAY_WHITE, hexToRgb(THEME_LINES.day.ink)!, THEME_LINES.day[t]), DAY_WHITE)])),
} as Record<"disabled" | "tint" | "--line-subtle" | "--line" | "--line-strong" | "--line-dashed", number>;

const STATUSES = ["--status-seated", "--status-sent", "--status-bill", "--status-paid", "--status-alert", "--agent"] as const;

/**
 * A brand's page background for the guest app, or null when there is none or the page could not keep its text
 * hierarchy on it (backgroundAllowed). The foreground follows the background's luminance: Day's tokens on a light
 * one, Service's on a dark one. The page and the sheets take the background; the fills, the status tints and the
 * lines are it moved toward the foreground. Each text token keeps its theme value where it reads, and is otherwise
 * mixed toward black or white (the pole) only as far as it must:
 * - ink-3 and ink-2 to 4.5:1 on the page, the fills and the tints, ink-2 a step (INK_STEP) above ink-3 on the page;
 * - the ink a step above ink-2 and at least 7:1 on the page, and 4.5:1 on the fills and the tints;
 * - every status and the accents to 4.5:1, the error and the warning keeping their hue (keepsHue).
 * Where any of that cannot be reached the background is refused. The disabled label, the tints and the lines are
 * kept at least as visible as Day's on white. An accent under 3:1 against the page (lost on it) gives its fill to
 * the ink, with the page colour as the label; the accent as text is moved like the other text.
 */
export function brandBackground(background: string | null | undefined, accent: string | null | undefined): { theme: "day" | "service"; style: Record<string, string> } | null {
  const bg = background ? hexToRgb(background) : null;
  if (!bg) return null;
  const theme: "day" | "service" = contrastRatio(WHITE, bg) > contrastRatio(BLACK, bg) ? "service" : "day";
  const pole = theme === "service" ? WHITE : BLACK;
  const text = THEME_TEXT[theme];
  const fills = [mix(bg, pole, 0.05), mix(bg, pole, 0.08)];
  // Each tint: the page with its status mixed in until it shows as much as Day's palest tint does on white.
  const tints = STATUSES.map((s) => {
    const hue = hexToRgb(text[s])!;
    for (let k = 6; k < 40; k++) if (contrastRatio(mix(bg, hue, k / 100), bg) >= QUIET_MIN.tint) return mix(bg, hue, k / 100);
    return mix(bg, hue, 0.4);
  });
  const grounds = [bg, ...fills, ...tints];
  // Each ink: its own minimum on the page, TEXT_MIN on the fills and the tints.
  const onPage = (page: number) => [page, ...grounds.slice(1).map(() => TEXT_MIN)];
  const ink3 = reach(text["--ink-3"], TEXT_MIN, grounds, pole);
  const ink2 = ink3 && reach(text["--ink-2"], onPage(Math.max(TEXT_MIN, contrastRatio(ink3, bg) * INK_STEP)), grounds, pole);
  const ink = ink2 && reach(text["--ink"], onPage(Math.max(INK_MIN, contrastRatio(ink2, bg) * INK_STEP)), grounds, pole);
  if (!ink3 || !ink2 || !ink) return null;
  const style: Record<string, string> = { "--bg": toHex(bg), "--surface": toHex(bg), "--surface-2": toHex(fills[0]!), "--surface-3": toHex(fills[1]!), "--ink": toHex(ink), "--ink-2": toHex(ink2), "--ink-3": toHex(ink3) };
  for (const token of ["--accent", ...STATUSES] as const) {
    const keeps = token === "--status-alert" || token === "--status-sent" ? keepsHue(hexToRgb(text[token])!) : undefined;
    const c = reach(text[token], TEXT_MIN, grounds, pole, keeps);
    if (!c) return null;
    style[token] = toHex(c);
  }
  STATUSES.forEach((s, i) => (style[s === "--agent" ? "--agent-tint" : `${s}-tint`] = toHex(tints[i]!)));
  style["--ink-disabled"] = toHex(reach(text["--ink-disabled"], QUIET_MIN.disabled, [bg, fills[0]!], pole)!);
  // Lines: the theme's, its alpha raised where needed to show as much as Day's line does on white, over whatever is under it.
  const lines = THEME_LINES[theme];
  const lineInk = hexToRgb(lines.ink)!;
  for (const t of ["--line-subtle", "--line", "--line-strong", "--line-dashed"] as const) {
    let a: number = lines[t];
    while (a < 0.6 && contrastRatio(mix(bg, lineInk, a), bg) < QUIET_MIN[t]) a = Math.round((a + 0.01) * 100) / 100;
    style[t] = `rgba(${lineInk.r}, ${lineInk.g}, ${lineInk.b}, ${a})`;
  }
  const inkHex = toHex(ink);
  const page = toHex(bg);
  // A control's edge and the switch's off track take the hint ink; the toast is the ink on the page, as the primary button is.
  Object.assign(style, { "--primary": inkHex, "--on-primary": page, "--focus": inkHex, "--line-input": style["--ink-3"]!, "--control-off": style["--ink-3"]!, "--toast": inkHex, "--on-toast": page });
  const fill = accent && HEX_RE.test(accent) ? accent : "#0d0d0d";
  const lost = contrastRatio(hexToRgb(fill)!, bg) < 3;
  style["--brand-accent"] = lost ? inkHex : fill;
  style["--on-brand-accent"] = lost ? page : onAccent(fill);
  style["--brand-accent-text"] = toHex(reach(fill, TEXT_MIN, grounds, pole)!);
  return { theme, style };
}

/** Whether the guest page can keep its full text hierarchy on `background` (see brandBackground); the server and the back office refuse it otherwise. */
export function backgroundAllowed(background: string): boolean {
  return brandBackground(background, null) !== null;
}

/** An accent against a brand's page: its contrast there, and whether the guest app gives its fill to the ink (under 3:1). */
export function accentOnBackground(accent: string, background: string): { ratio: number; lost: boolean } | null {
  const a = hexToRgb(accent);
  const b = hexToRgb(background);
  if (!a || !b) return null;
  const ratio = contrastRatio(a, b);
  return { ratio, lost: ratio < 3 };
}
