/**
 * A brand's logo. There is no file store: the image lives in the brand's row as a data URL, so it is kept small, or
 * the brand points at an image on the web by its https address. The back office reads a chosen file into a data URL;
 * the register applies the same check to whatever it is sent, with the same wording.
 */

/** The largest logo file, in bytes (100 KB). */
export const LOGO_MAX_BYTES = 100 * 1024;
/** The image types a logo can be. */
export const LOGO_TYPES = ["image/png", "image/jpeg", "image/webp", "image/svg+xml"] as const;
/** The longest https address a logo can have. */
export const LOGO_MAX_URL_LENGTH = 2048;

export const LOGO_TYPE_PROBLEM = "Use a PNG, JPEG, WebP or SVG image";
export const LOGO_SIZE_PROBLEM = "Use an image of 100 KB or less";
export const LOGO_HINT = "PNG, JPEG, WebP or SVG, up to 100 KB.";

const HTTPS_RE = /^https:\/\/[^\s"'<>()]+$/;
const DATA_URL_RE = /^data:([a-z+/-]+);base64,([A-Za-z0-9+/]*={0,2})$/;

/** What is wrong with a chosen file, in words for the person who chose it; null when it can be the logo. */
export function logoFileProblem(file: { type: string; size: number }): string | null {
  if (!(LOGO_TYPES as readonly string[]).includes(file.type)) return LOGO_TYPE_PROBLEM;
  if (file.size > LOGO_MAX_BYTES) return LOGO_SIZE_PROBLEM;
  return null;
}

/** What is wrong with a logo as stored (a base64 data URL of an image, or an https address); null when it is fine. */
export function logoUrlProblem(url: string): string | null {
  if (url.startsWith("https://")) {
    if (url.length > LOGO_MAX_URL_LENGTH) return `Use an image address of at most ${LOGO_MAX_URL_LENGTH} characters`;
    return HTTPS_RE.test(url) ? null : "Use a full https:// image address";
  }
  const m = DATA_URL_RE.exec(url);
  if (!m) return url.startsWith("data:") ? LOGO_TYPE_PROBLEM : "Use a full https:// image address";
  const body = m[2]!;
  const padding = body.endsWith("==") ? 2 : body.endsWith("=") ? 1 : 0;
  return logoFileProblem({ type: m[1]!, size: (body.length * 3) / 4 - padding });
}
