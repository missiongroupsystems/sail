import { PRODUCT_IMAGE_LONG_SIDE, PRODUCT_IMAGE_MAX_BYTES, PRODUCT_IMAGE_SMALL_LONG_SIDE, PRODUCT_IMAGE_SMALL_MAX_BYTES } from "@sail/shared";
import { encodeAttempts, outputSize, previewSize, sameShape, type Rect, type Size } from "./photo-crop";

/**
 * A chosen photo, opened in the browser, and the crop saved from it. Only the saved crop is ever sent: a WebP (or a
 * JPEG where the browser cannot write WebP) small enough for the register's cap. The original never leaves the device.
 */

/** What the file picker offers. HEIC opens only where the browser can decode it (Safari); elsewhere it is said. */
export const PHOTO_ACCEPT = "image/jpeg,image/png,image/webp,image/heic,image/heif";
const PHOTO_TYPES = new Set(PHOTO_ACCEPT.split(","));
export const PHOTO_TYPE_PROBLEM = "Choose a JPEG, PNG, WebP or HEIC photo";
export const PHOTO_OPEN_PROBLEM = "This photo could not be opened here. Choose a JPEG, PNG or WebP.";
export const PHOTO_SAVE_PROBLEM = "This photo could not be made small enough. Zoom in and try again.";

/** `url` is the original's address; `preview`, when the photo is large, a smaller copy's for the editor to show. */
export type OpenedPhoto = { source: CanvasImageSource; url: string; size: Size; preview?: string };
/** `small`: the same crop at most 320 pixels a side and 60 KB, for the POS buttons; left out when it could not be made. */
export type SavedPhoto = { blob: Blob; width: number; height: number; small?: { blob: Blob; width: number; height: number } };

/** Why a file cannot be a photo, before it is opened; null when it may be one. */
export function photoFileProblem(file: { type: string; name: string }): string | null {
  if (PHOTO_TYPES.has(file.type)) return null;
  // Some systems give a HEIC photo no type at all.
  if (!file.type && /\.(heic|heif)$/i.test(file.name)) return null;
  return PHOTO_TYPE_PROBLEM;
}

/**
 * Open a file as the browser sees it, turned the right way up (the browser applies the camera's orientation). A large
 * photo (a phone's 48 MP) is shown in the editor as a copy at most 2000 pixels a side, decoded at that size where the
 * browser can; the crop is still drawn from the original when it is saved.
 */
export async function openPhoto(file: Blob): Promise<OpenedPhoto> {
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.decoding = "async";
  try {
    // Loaded, not decoded: its size is known without decoding every pixel.
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error(PHOTO_OPEN_PROBLEM));
      img.src = url;
    });
    if (!img.naturalWidth || !img.naturalHeight) throw new Error(PHOTO_OPEN_PROBLEM);
    const size = { width: img.naturalWidth, height: img.naturalHeight };
    const small = previewSize(size);
    if (!small) {
      await img.decode();
      return { source: img, url, size };
    }
    // Where the browser cannot make the copy, the editor shows the original, as long as the browser can decode it.
    const preview = await previewCopy(file, size, small).catch(() => img.decode().then(() => undefined));
    return { source: img, url, size, ...(preview ? { preview } : {}) };
  } catch {
    URL.revokeObjectURL(url);
    throw new Error(PHOTO_OPEN_PROBLEM);
  }
}

/**
 * A smaller copy of the photo for the editor, as an address; resized while decoding where the browser can. Only its
 * width is asked for, so the copy keeps the shape the browser decoded: one not the photo's shape (the orientation
 * ignored) is refused, and the editor shows the original.
 */
async function previewCopy(file: Blob, photo: Size, size: Size): Promise<string> {
  const bitmap = await createImageBitmap(file, { resizeWidth: size.width, resizeQuality: "high", imageOrientation: "from-image" });
  try {
    if (!sameShape(photo, bitmap)) throw new Error(PHOTO_OPEN_PROBLEM);
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error(PHOTO_OPEN_PROBLEM);
    // A browser that ignores the resize gives the whole photo: drawn at the copy's size either way.
    ctx.drawImage(bitmap, 0, 0, size.width, size.height);
    const blob = await toBlob(canvas, "image/jpeg", 0.9);
    if (!blob) throw new Error(PHOTO_OPEN_PROBLEM);
    return URL.createObjectURL(blob);
  } finally {
    bitmap.close();
  }
}

const toBlob = (canvas: HTMLCanvasElement, type: string, quality: number) => new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));

/**
 * Draw the crop at most 1600 pixels on its longest side and save it under the cap: lower quality first, then smaller.
 * Its small copy for the POS buttons is drawn from the same crop the same way, at most 320 pixels and 60 KB; one that
 * cannot be made is left out, and the buttons show the photo itself.
 */
export async function savePhoto(photo: OpenedPhoto, rect: Rect): Promise<SavedPhoto> {
  const main = await encode(photo, rect, PRODUCT_IMAGE_LONG_SIDE, PRODUCT_IMAGE_MAX_BYTES);
  if (!main) throw new Error(PHOTO_SAVE_PROBLEM);
  const small = await encode(photo, rect, PRODUCT_IMAGE_SMALL_LONG_SIDE, PRODUCT_IMAGE_SMALL_MAX_BYTES);
  return small ? { ...main, small } : main;
}

async function encode(photo: OpenedPhoto, rect: Rect, longSide: number, maxBytes: number): Promise<{ blob: Blob; width: number; height: number } | null> {
  for (const attempt of encodeAttempts(longSide)) {
    const out = outputSize(rect, attempt.longSide);
    const canvas = document.createElement("canvas");
    canvas.width = out.width;
    canvas.height = out.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) break;
    // A transparent PNG saved as JPEG would turn black where it was clear.
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(photo.source, rect.x, rect.y, rect.width, rect.height, 0, 0, out.width, out.height);
    let blob = await toBlob(canvas, "image/webp", attempt.quality);
    // A browser that cannot write WebP gives a PNG instead: JPEG then.
    if (!blob || blob.type !== "image/webp") blob = await toBlob(canvas, "image/jpeg", attempt.quality);
    if (blob && (blob.type === "image/webp" || blob.type === "image/jpeg") && blob.size <= maxBytes) return { blob, width: out.width, height: out.height };
  }
  return null;
}

/** A photo's address in the back office, through its own API proxy. */
export const photoSrc = (url: string) => `/api${url}`;
