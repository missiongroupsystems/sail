import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { accentText, backgroundAllowed, brandAccentStyle, brandBackground, contrastRatio, DAY_QUIET, hexToRgb, INK_MIN, INK_STEP, onAccent, QUIET_MIN, THEME_LINES, THEME_TEXT, type Rgb } from "./lib/contrast";

/*
 * WCAG AA for every text-and-fill pair the components wear, in Day and in Service. The values are read from
 * styles.css itself, so the test cannot drift from the stylesheet. Text needs 4.5:1 (1.4.3); a control's boundary
 * or a mark that carries meaning needs 3:1 (1.4.11). Hairlines that only divide, disabled text and decoration are
 * exempt, as WCAG has them, and are not listed. A component that puts text on a new fill adds a pair here.
 */

const css = readFileSync(resolve(import.meta.dirname, "styles.css"), "utf8");

/** The custom properties declared in the first block that opens with `selector {`. */
function block(selector: string): Record<string, string> {
  const start = css.indexOf(`\n${selector} {`);
  if (start < 0) throw new Error(`No ${selector} block in styles.css`);
  const body = css.slice(start, css.indexOf("\n}", start));
  const vars: Record<string, string> = {};
  for (const m of body.matchAll(/(--[\w-]+):\s*([^;]+);/g)) vars[m[1]!] = m[2]!.trim();
  return vars;
}

const DAY = block(":root");
const SERVICE = { ...DAY, ...block('[data-theme="service"]') };
const GUEST = { ...DAY, ...block('[data-surface="guest"]') };

type Rgba = Rgb & { a: number };

function parse(value: string, vars: Record<string, string>): Rgba {
  const v = value.trim();
  const ref = /^var\((--[\w-]+)\)$/.exec(v);
  if (ref) return parse(vars[ref[1]!] ?? "", vars);
  const rgb = hexToRgb(v);
  if (rgb) return { ...rgb, a: 1 };
  const rgba = /^rgba\(\s*(\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\s*\)$/.exec(v);
  if (rgba) return { r: Number(rgba[1]), g: Number(rgba[2]), b: Number(rgba[3]), a: Number(rgba[4]) };
  throw new Error(`Cannot read colour "${value}"`);
}

/** A token as the eye sees it on `under`: alpha colours (the hairlines) are composited first. */
function seen(token: string, vars: Record<string, string>, under = "--surface"): Rgb {
  const c = parse(vars[token] ?? token, vars);
  if (c.a === 1) return c;
  const base = seen(under, vars);
  const mix = (x: number, y: number) => x * c.a + y * (1 - c.a);
  return { r: mix(c.r, base.r), g: mix(c.g, base.g), b: mix(c.b, base.b) };
}

type Pair = { fg: string; bg: string; bar: 4.5 | 3; where: string };

const PAIRS: Pair[] = [
  { fg: "--ink", bg: "--bg", bar: 4.5, where: "page text" },
  { fg: "--ink", bg: "--surface", bar: 4.5, where: "text on the sheet" },
  { fg: "--ink", bg: "--surface-2", bar: 4.5, where: "keys, quiet buttons, filled chips" },
  { fg: "--ink", bg: "--surface-3", bar: 4.5, where: "pressed keys, selected rows" },
  { fg: "--ink-2", bg: "--bg", bar: 4.5, where: "secondary text on the page" },
  { fg: "--ink-2", bg: "--surface", bar: 4.5, where: "secondary text" },
  { fg: "--ink-2", bg: "--surface-2", bar: 4.5, where: "secondary text on a fill (Badge neutral, rail)" },
  { fg: "--ink-2", bg: "--surface-3", bar: 4.5, where: "secondary text on a selected row" },
  { fg: "--ink-3", bg: "--surface", bar: 4.5, where: "hints, counts, placeholders" },
  { fg: "--ink-3", bg: "--surface-2", bar: 4.5, where: "placeholder in a filled field" },
  { fg: "--ink-3", bg: "--surface-3", bar: 4.5, where: "placeholder in a hovered or focused field" },
  { fg: "--ink-2", bg: "--status-alert-tint", bar: 4.5, where: "secondary text on an alert tint" },
  { fg: "--on-primary", bg: "--status-alert", bar: 4.5, where: "destructive button" },
  { fg: "--on-primary", bg: "--status-paid", bar: 4.5, where: "text on a paid fill" },
  { fg: "--on-primary", bg: "--primary", bar: 4.5, where: "primary button" },
  { fg: "--on-accent", bg: "--accent", bar: 4.5, where: "text on the accent" },
  { fg: "--accent", bg: "--surface", bar: 4.5, where: "a link" },
  { fg: "--status-seated", bg: "--surface", bar: 4.5, where: "Seated" },
  { fg: "--status-sent", bg: "--surface", bar: 4.5, where: "Sent" },
  { fg: "--status-bill", bg: "--surface", bar: 4.5, where: "Bill asked" },
  { fg: "--status-paid", bg: "--surface", bar: 4.5, where: "Paid" },
  { fg: "--status-alert", bg: "--surface", bar: 4.5, where: "alerts and errors" },
  { fg: "--agent", bg: "--surface", bar: 4.5, where: "assistant text" },
  { fg: "--status-alert", bg: "--bg", bar: 4.5, where: "errors on the page" },
  { fg: "--status-seated", bg: "--status-seated-tint", bar: 4.5, where: "Seated badge" },
  { fg: "--status-sent", bg: "--status-sent-tint", bar: 4.5, where: "Sent badge" },
  { fg: "--status-bill", bg: "--status-bill-tint", bar: 4.5, where: "Bill badge" },
  { fg: "--status-paid", bg: "--status-paid-tint", bar: 4.5, where: "Paid badge" },
  { fg: "--status-alert", bg: "--status-alert-tint", bar: 4.5, where: "alert badge, inline error" },
  { fg: "--agent", bg: "--agent-tint", bar: 4.5, where: "assistant chip" },
  { fg: "--ink", bg: "--status-alert-tint", bar: 4.5, where: "inline error message" },
  { fg: "--focus", bg: "--surface", bar: 3, where: "focus ring on the sheet" },
  { fg: "--focus", bg: "--bg", bar: 3, where: "focus ring on the page" },
  { fg: "--primary", bg: "--surface", bar: 3, where: "switch on, checkbox ticked" },
  { fg: "--line-input", bg: "--surface", bar: 3, where: "checkbox box, empty PIN dot, neutral status dot" },
  { fg: "--line-input", bg: "--bg", bar: 3, where: "empty PIN dot on the page" },
  { fg: "--control-off", bg: "--surface", bar: 3, where: "switch off track" },
  { fg: "--line-input", bg: "--surface-2", bar: 3, where: "checkbox box on a fill" },
  { fg: "--status-seated", bg: "--bg", bar: 3, where: "status dot on the page" },
  { fg: "--status-sent", bg: "--bg", bar: 3, where: "status dot on the page" },
  { fg: "--status-bill", bg: "--bg", bar: 3, where: "status dot on the page" },
  { fg: "--status-paid", bg: "--bg", bar: 3, where: "status dot on the page" },
  { fg: "--status-alert", bg: "--bg", bar: 3, where: "status dot on the page" },
];

const THEMES = { Day: DAY, Service: SERVICE } as const;

describe("token contrast", () => {
  for (const [theme, vars] of Object.entries(THEMES)) {
    for (const p of PAIRS) {
      it(`${theme}: ${p.fg} on ${p.bg} (${p.where})`, () => {
        const ratio = contrastRatio(seen(p.fg, vars, p.bg), seen(p.bg, vars));
        expect(ratio, `${ratio.toFixed(2)}:1, needs ${p.bar}:1`).toBeGreaterThanOrEqual(p.bar);
      });
    }
  }

  it("Day and Service give every status a different hue, so tables stay distinguishable", () => {
    for (const vars of Object.values(THEMES)) {
      const hexes = ["--status-seated", "--status-sent", "--status-bill", "--status-paid", "--status-alert", "--agent"].map((t) => vars[t]);
      expect(new Set(hexes).size).toBe(hexes.length);
    }
  });

  it("Service: every neutral is achromatic (r = g = b), so no tint creeps into the blacks and greys", () => {
    // Not neutrals, so allowed a hue: the status colours and their tints, tile colours, the brand and assistant
    // tokens, and the shadows (stacks of values, not one colour). Any other colour token added to the Service block
    // is held achromatic.
    const ALLOWED_HUE = [/^--status-/, /^--tile-/, /^--brand-/, /^--agent/, /^--shadow-/];
    const NEUTRALS = Object.keys(block('[data-theme="service"]')).filter((t) => !ALLOWED_HUE.some((re) => re.test(t)));
    expect(NEUTRALS).toEqual(expect.arrayContaining(["--bg", "--surface", "--ink", "--primary", "--control-off"]));
    for (const t of NEUTRALS) {
      const { r, g, b } = parse(SERVICE[t] ?? "", SERVICE);
      expect([g, b], `${t} ${SERVICE[t]}`).toEqual([r, r]);
    }
  });

  it("guest: the default accent carries its label at 4.5:1 and reads as text on the sheet", () => {
    expect(contrastRatio(seen("--on-brand-accent", GUEST), seen("--brand-accent", GUEST))).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(seen("--brand-accent", GUEST), seen("--surface", GUEST))).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(seen("--brand-accent-text", GUEST), seen("--surface", GUEST))).toBeGreaterThanOrEqual(4.5);
    expect(accentText(GUEST["--brand-accent"]!)).toBe(GUEST["--brand-accent-text"]);
  });
});

describe("onAccent", () => {
  it("gives every accent a label colour at 4.5:1 or better", () => {
    // Every 17th step of each channel: 4,096 accents, light, dark and the mid tones where neither white nor ink is enough.
    for (let r = 0; r <= 255; r += 17)
      for (let g = 0; g <= 255; g += 17)
        for (let b = 0; b <= 255; b += 17) {
          const hex = `#${[r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("")}`;
          const ratio = contrastRatio(hexToRgb(onAccent(hex))!, hexToRgb(hex)!);
          expect(ratio, `${onAccent(hex)} on ${hex}`).toBeGreaterThanOrEqual(4.5);
        }
  });

  it("keeps white on a dark accent and ink on a light one", () => {
    expect(onAccent("#173527")).toBe("#ffffff");
    expect(onAccent("#f5d90a")).toBe("#0d0d0d");
  });
});

describe("accentText", () => {
  it("gives every accent a text colour at 4.5:1 or better on the white guest sheet", () => {
    for (let r = 0; r <= 255; r += 17)
      for (let g = 0; g <= 255; g += 17)
        for (let b = 0; b <= 255; b += 17) {
          const hex = `#${[r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("")}`;
          const ratio = contrastRatio(hexToRgb(accentText(hex))!, { r: 255, g: 255, b: 255 });
          expect(ratio, `${accentText(hex)} for ${hex}`).toBeGreaterThanOrEqual(4.5);
        }
  });

  it("keeps an accent that already reads and darkens one that does not", () => {
    expect(accentText("#173527")).toBe("#173527");
    expect(accentText("#f5d90a")).not.toBe("#f5d90a");
    expect(accentText("nope")).toBe("#173527");
  });
});

describe("keyboard focus", () => {
  it("restores the outline style outside every layer, so outline-none cannot hide a focus ring", () => {
    // Strip @layer and @theme blocks with their nested braces, leaving the unlayered rules.
    let unlayered = "";
    let depth = 0;
    let skipping = 0;
    for (let i = 0; i < css.length; i++) {
      const rest = css.slice(i);
      if (depth === 0 && /^@(layer|theme|utility|keyframes|source|import)/.test(rest)) skipping = 1;
      const ch = css[i]!;
      if (skipping && depth === 0 && ch === ";") {
        skipping = 0;
        continue;
      }
      if (ch === "{") depth++;
      if (ch === "}") {
        depth--;
        if (depth === 0 && skipping) {
          skipping = 0;
          continue;
        }
      }
      if (!skipping) unlayered += ch;
    }
    expect(unlayered).toMatch(/\[data-focus-visible\],\s*:focus-visible\s*\{\s*--tw-outline-style:\s*solid;\s*\}/);
  });
});

describe("brandAccentStyle", () => {
  it("sets the accent, the label on it and the accent as text, from the same helpers", () => {
    expect(brandAccentStyle("#f5d90a")).toEqual({ "--brand-accent": "#f5d90a", "--on-brand-accent": onAccent("#f5d90a"), "--brand-accent-text": accentText("#f5d90a") });
  });

  it("sets nothing without an accent or with one that is not #rrggbb, so the surface keeps its defaults", () => {
    expect(brandAccentStyle(null)).toEqual({});
    expect(brandAccentStyle(undefined)).toEqual({});
    expect(brandAccentStyle("")).toEqual({});
    expect(brandAccentStyle("red")).toEqual({});
    expect(brandAccentStyle("#fff")).toEqual({});
  });
});

describe("brandBackground", () => {
  const LIGHT = "#F6F1E7";
  const DARK = "#14213D";
  /** Mid tones and saturated colours on which the inks would collapse into one and an error would lose its red. */
  const REFUSED = ["#777777", "#2E8B57", "#B4235E", "#5B4CD6", "#808080", "#5A5A5A", "#2E7D57"];
  /** Deep brand colours white text reads well on. */
  const DEEP = ["#2C5F2D", "#1A5276", "#4A5568", "#4A4A4A", "#3D5A40", "#6D4C41"];
  const ACCENTS = [null, "#B4235E", "#173527", "#F5D90A", "#1B2A4A", "#FFFFFF", "#5B4CD6"];
  /** The guest's tokens with a background applied: its theme's tokens from styles.css, then the brand's. */
  const applied = (background: string, accent: string | null = null) => {
    const b = brandBackground(background, accent)!;
    return { theme: b.theme, vars: { ...(b.theme === "service" ? SERVICE : DAY), ...block('[data-surface="guest"]'), ...b.style } };
  };
  const hex = (r: number, g: number, b: number) => `#${[r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("")}`;
  /** Every 34th step of each channel (512 colours), and the ones the guest app is allowed to take. */
  const SWEEP: string[] = [];
  for (let r = 0; r <= 255; r += 34) for (let g = 0; g <= 255; g += 34) for (let b = 0; b <= 255; b += 34) SWEEP.push(hex(Math.min(r, 255), Math.min(g, 255), Math.min(b, 255)));
  const ALLOWED = SWEEP.filter(backgroundAllowed);
  const c = (fg: string, bg: string, vars: Record<string, string>) => contrastRatio(seen(fg, vars, bg), seen(bg, vars));
  const GROUNDS = ["--bg", "--surface-2", "--surface-3", "--status-alert-tint", "--status-sent-tint"];

  it("sets nothing without a background or with one that is not #rrggbb, so the guest app keeps its white page", () => {
    for (const none of [null, undefined, "", "white", "#fff", "#12345G"]) expect(brandBackground(none, "#173527")).toBeNull();
  });

  it("reads its Day and Service starting values from styles.css, so it cannot drift from the themes", () => {
    for (const [token, value] of Object.entries(THEME_TEXT.day)) expect(DAY[token], token).toBe(value);
    for (const [token, value] of Object.entries(THEME_TEXT.service)) expect(SERVICE[token], token).toBe(value);
    for (const [theme, vars] of [["day", DAY], ["service", SERVICE]] as const)
      for (const t of ["--line-subtle", "--line", "--line-strong", "--line-dashed"] as const) {
        const { r, g, b } = hexToRgb(THEME_LINES[theme].ink)!;
        expect(vars[t], t).toBe(`rgba(${r}, ${g}, ${b}, ${THEME_LINES[theme][t]})`);
      }
    expect(DAY["--surface"]).toBe(DAY_QUIET.surface);
    expect(DAY["--surface-2"]).toBe(DAY_QUIET["--surface-2"]);
    // The palest of Day's tints on white is the one every brand tint must at least match.
    const tints = Object.keys(DAY).filter((t) => t.endsWith("-tint"));
    expect(Math.min(...tints.map((t) => c(t, "--surface", DAY)))).toBeCloseTo(QUIET_MIN.tint, 6);
  });

  it("refuses a mid tone or a saturated colour on which the page would lose its hierarchy, and takes light and dark ones", () => {
    for (const bg of REFUSED) {
      expect(backgroundAllowed(bg), bg).toBe(false);
      expect(brandBackground(bg, "#B4235E"), bg).toBeNull();
    }
    for (const bg of ["#FFFFFF", LIGHT, "#FFF8E7", "#E8F0FA", "#FDE68A", "#D9D9D9", DARK, "#1B2A4A", "#264653", "#333333", "#000000", ...DEEP]) expect(backgroundAllowed(bg), bg).toBe(true);
    // About three in five are taken (61%): a sanity bound, so a change to the rule that refuses far more or far fewer shows.
    expect(ALLOWED.length / SWEEP.length).toBeGreaterThan(0.55);
    expect(ALLOWED.length / SWEEP.length).toBeLessThan(0.67);
  });

  it("picks dark ink on a light background and light ink on a dark one", () => {
    expect(applied(LIGHT).theme).toBe("day");
    expect(applied(LIGHT).vars["--ink"]).toBe(DAY["--ink"]);
    expect(applied(DARK).theme).toBe("service");
    expect(applied(DARK).vars["--ink"]).toBe(SERVICE["--ink"]);
  });

  it("on every allowed background keeps the hierarchy: ink at 7:1 on the page, each ink a distinct step above the next there, all at 4.5:1 on every fill", () => {
    for (const bg of ALLOWED) {
      const { vars } = applied(bg);
      const [ink, ink2, ink3] = ["--ink", "--ink-2", "--ink-3"].map((t) => c(t, "--bg", vars)) as [number, number, number];
      expect(ink, `ink on ${bg}`).toBeGreaterThanOrEqual(INK_MIN);
      expect(ink / ink2, `ink over ink-2 on ${bg}`).toBeGreaterThanOrEqual(INK_STEP);
      expect(ink2 / ink3, `ink-2 over ink-3 on ${bg}`).toBeGreaterThanOrEqual(INK_STEP);
      for (const ground of GROUNDS) for (const t of ["--ink", "--ink-2", "--ink-3"]) expect(c(t, ground, vars), `${t} on ${ground} of ${bg}`).toBeGreaterThanOrEqual(4.5);
      expect(new Set([vars["--ink"], vars["--ink-2"], vars["--ink-3"]]).size, `three inks on ${bg}`).toBe(3);
    }
  });

  it("on every allowed background an error and a warning read at 4.5:1 on the page, its fills and their own tint", () => {
    for (const bg of [...ALLOWED, ...DEEP]) {
      const { vars } = applied(bg);
      for (const t of ["--status-alert", "--status-sent"] as const)
        for (const ground of ["--bg", "--surface-2", "--surface-3", `${t}-tint`]) expect(c(t, ground, vars), `${t} on ${ground} of ${bg}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("keeps the error red and the warning amber: takes a page they still read on in colour, refuses one where they would turn grey", () => {
    // Measured on the page / its darker fill (--surface-3), the lowest of the grounds.
    const TAKEN: Record<string, [alert: string, sent: string]> = {
      "#2C5F2D": ["#fbd4d0", "#eedaba"], // red 5.55 / 4.52:1, amber 5.53 / 4.50:1
      "#4A5568": ["#fbd6d1", "#efdcbd"], // red 5.61 / 4.53:1, amber 5.61 / 4.53:1
      "#F6F1E7": ["#b43228", "#825b0f"], // red 5.44 / 4.56:1, amber 5.40 / 4.53:1
      "#14213D": ["#f27a6c", "#d6a85a"], // red 5.91 / 4.66:1, amber 7.31 / 5.76:1
    };
    for (const [bg, [alert, sent]] of Object.entries(TAKEN)) {
      const { vars } = applied(bg);
      expect([vars["--status-alert"], vars["--status-sent"]], bg).toEqual([alert, sent]);
      const red = hexToRgb(alert)!;
      const amber = hexToRgb(sent)!;
      expect(red.r > red.g && red.r > red.b, `${alert} is red`).toBe(true);
      expect(amber.r > amber.g && amber.g > amber.b, `${sent} is amber`).toBe(true);
    }
    // The ink reads on these (white 7.46, 7.06 and 7.23:1), but the red, lightened as far as it stays red (#fbd6d1),
    // reaches only 4.47, 4.45 and 4.48:1 on the darker fill; any lighter and it is grey, so the page is refused.
    for (const bg of ["#555555", "#7733BB", "#1155AA"]) expect(backgroundAllowed(bg), bg).toBe(false);
  });

  it("on every allowed background every text and mark pair the components wear clears its bar", () => {
    for (const bg of ALLOWED) {
      const { vars } = applied(bg);
      for (const p of PAIRS) expect(c(p.fg, p.bg, vars), `${p.fg} on ${p.bg} (${p.where}) of ${bg}`).toBeGreaterThanOrEqual(p.bar);
    }
  });

  it("on every allowed background the quiet tokens show at least as much as Day's do on white, and the toast stands off the page", () => {
    // The grabber on a photo: white at 80% on the scrim band, measured over the fill a photo shows while it loads.
    const grabber = (vars: Record<string, string>) => {
      const band = seen("--scrim", vars, "--surface-2");
      const w = { r: 255 * 0.8 + band.r * 0.2, g: 255 * 0.8 + band.g * 0.2, b: 255 * 0.8 + band.b * 0.2 };
      return contrastRatio(w, band);
    };
    const dayGrabber = grabber(DAY);
    for (const bg of ALLOWED) {
      const { vars } = applied(bg);
      // Disabled text may be faint, but no fainter than Day's on its fill, and still below the hint ink.
      expect(c("--ink-disabled", "--surface-2", vars), `disabled label on ${bg}`).toBeGreaterThanOrEqual(QUIET_MIN.disabled);
      expect(c("--ink-disabled", "--surface-2", vars), `disabled below ink-3 on ${bg}`).toBeLessThan(c("--ink-3", "--surface-2", vars));
      for (const t of ["--status-seated-tint", "--status-sent-tint", "--status-bill-tint", "--status-paid-tint", "--status-alert-tint", "--agent-tint"]) expect(c(t, "--bg", vars), `${t} on ${bg}`).toBeGreaterThanOrEqual(QUIET_MIN.tint);
      for (const t of ["--line-subtle", "--line", "--line-strong", "--line-dashed"] as const) expect(c(t, "--bg", vars), `${t} on ${bg}`).toBeGreaterThanOrEqual(QUIET_MIN[t] - 0.01);
      // A toast carries state: 3:1 against the page, and its words 4.5:1 on it.
      expect(c("--toast", "--bg", vars), `toast on ${bg}`).toBeGreaterThanOrEqual(3);
      expect(c("--on-toast", "--toast", vars), `toast text on ${bg}`).toBeGreaterThanOrEqual(4.5);
      expect(grabber(vars), `grabber on ${bg}`).toBeGreaterThanOrEqual(dayGrabber - 0.01);
    }
  });

  it("on every allowed background, with any accent, the accent's fill stands 3:1 off the page and carries its label", () => {
    for (const bg of ALLOWED)
      for (const accent of ACCENTS) {
        const { vars } = applied(bg, accent);
        expect(c("--brand-accent", "--bg", vars), `${accent} on ${bg}`).toBeGreaterThanOrEqual(3);
        expect(c("--on-brand-accent", "--brand-accent", vars), `label on ${accent}, ${bg}`).toBeGreaterThanOrEqual(4.5);
        for (const ground of GROUNDS) expect(c("--brand-accent-text", ground, vars), `${accent} as text on ${ground} of ${bg}`).toBeGreaterThanOrEqual(4.5);
      }
  });

  it("keeps an accent that stands out on the page, and gives the ink's fill to one lost on it", () => {
    const kept = applied(LIGHT, "#B4235E").vars;
    expect(kept["--brand-accent"]).toBe("#B4235E");
    expect(kept["--on-brand-accent"]).toBe(onAccent("#B4235E"));
    // A dark accent on a dark page, and the default ink accent on one: the fill turns light, the label takes the page.
    for (const accent of ["#1B2A4A", null]) {
      const lost = applied(DARK, accent).vars;
      expect(lost["--brand-accent"]).toBe(lost["--ink"]);
      expect(lost["--on-brand-accent"]).toBe(DARK.toLowerCase());
    }
  });
});
