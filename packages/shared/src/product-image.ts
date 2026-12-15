/**
 * A product's photo. The back office crops and shrinks it in the browser, and the register keeps the result in a table
 * of its own (never in the product's row), so product reads stay small. The register checks what it is sent with these
 * rules, from the bytes themselves: the type a client declares is not trusted.
 */

/** The largest photo the register keeps, in bytes (400 KB). */
export const PRODUCT_IMAGE_MAX_BYTES = 400 * 1024;
/** The types a stored photo can be. */
export const PRODUCT_IMAGE_TYPES = ["image/jpeg", "image/webp"] as const;
export type ProductImageType = (typeof PRODUCT_IMAGE_TYPES)[number];
/** The longest side the back office sends; the register refuses anything past the second limit. */
export const PRODUCT_IMAGE_LONG_SIDE = 1600;
export const PRODUCT_IMAGE_MAX_SIDE = 4096;
/**
 * The photo's small copy, for the POS buttons (a 56px band): the back office sends it with the photo, at most this many
 * pixels on its longest side and this many bytes (60 KB), the same types. The register refuses one larger on either.
 */
export const PRODUCT_IMAGE_SMALL_LONG_SIDE = 320;
export const PRODUCT_IMAGE_SMALL_MAX_BYTES = 60 * 1024;

export const PRODUCT_IMAGE_TYPE_PROBLEM = "Use a JPEG or WebP image";
export const PRODUCT_IMAGE_SIZE_PROBLEM = "Use a photo of 400 KB or less";

/** The image type the bytes are, from their signature; null for anything but JPEG and WebP. */
export function sniffImageType(b: Uint8Array): ProductImageType | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 16 && ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP" && ascii(b, 12, 3) === "VP8") return "image/webp";
  return null;
}

/** Width and height in pixels, read from a JPEG's frame header or a WebP's first chunk; null when they cannot be found. */
export function imageDimensions(b: Uint8Array): { width: number; height: number } | null {
  const type = sniffImageType(b);
  const size = type === "image/jpeg" ? jpegSize(b) : type === "image/webp" ? webpSize(b) : null;
  return size && size.width > 0 && size.height > 0 ? size : null;
}

/** Why the register would refuse these bytes as a photo, in words for the person who chose it; null when it can be one. */
export function productImageProblem(b: Uint8Array): string | null {
  if (b.length > PRODUCT_IMAGE_MAX_BYTES) return PRODUCT_IMAGE_SIZE_PROBLEM;
  const size = imageDimensions(b);
  if (!size) return PRODUCT_IMAGE_TYPE_PROBLEM;
  if (size.width > PRODUCT_IMAGE_MAX_SIDE || size.height > PRODUCT_IMAGE_MAX_SIDE) return `Use a photo of at most ${PRODUCT_IMAGE_MAX_SIDE} pixels a side`;
  return null;
}

function ascii(b: Uint8Array, at: number, n: number): string {
  let s = "";
  for (let i = at; i < at + n && i < b.length; i++) s += String.fromCharCode(b[i]!);
  return s;
}

/** The first start-of-frame marker's size. Segments before it are skipped by their lengths; scan data before one means none. */
function jpegSize(b: Uint8Array): { width: number; height: number } | null {
  let i = 2;
  while (i + 3 < b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1]!;
    // Fill bytes before a marker.
    if (marker === 0xff) {
      i++;
      continue;
    }
    // Markers without a length: restart markers and the start of image.
    if ((marker >= 0xd0 && marker <= 0xd8) || marker === 0x01) {
      i += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) return null;
    const length = (b[i + 2]! << 8) | b[i + 3]!;
    if (length < 2) return null;
    const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isFrame) {
      if (i + 8 >= b.length) return null;
      return { height: (b[i + 5]! << 8) | b[i + 6]!, width: (b[i + 7]! << 8) | b[i + 8]! };
    }
    i += 2 + length;
  }
  return null;
}

function webpSize(b: Uint8Array): { width: number; height: number } | null {
  const chunk = ascii(b, 12, 4);
  if (chunk === "VP8 " && b.length >= 30) {
    // Lossy: a frame tag (3 bytes), the start code 9d 01 2a, then 14-bit width and height.
    if (b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) return null;
    return { width: (b[26]! | (b[27]! << 8)) & 0x3fff, height: (b[28]! | (b[29]! << 8)) & 0x3fff };
  }
  if (chunk === "VP8L" && b.length >= 25) {
    // Lossless: a signature byte, then width and height less one, 14 bits each.
    if (b[20] !== 0x2f) return null;
    const [b1, b2, b3, b4] = [b[21]!, b[22]!, b[23]!, b[24]!];
    return { width: 1 + (b1 | ((b2 & 0x3f) << 8)), height: 1 + (((b2 & 0xc0) >> 6) | (b3 << 2) | ((b4 & 0x0f) << 10)) };
  }
  if (chunk === "VP8X" && b.length >= 30) {
    // Extended: the canvas size less one, 24 bits each.
    return { width: 1 + (b[24]! | (b[25]! << 8) | (b[26]! << 16)), height: 1 + (b[27]! | (b[28]! << 8) | (b[29]! << 16)) };
  }
  return null;
}
