import { PRODUCT_IMAGE_LONG_SIDE, PRODUCT_IMAGE_MAX_BYTES } from "@sail/shared";
import { encodeAttempts, outputSize, type Rect, type Size } from "./photo-crop";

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

export type OpenedPhoto = { source: CanvasImageSource; url: string; size: Size };
export type SavedPhoto = { blob: Blob; width: number; height: number };

/** Why a file cannot be a photo, before it is opened; null when it may be one. */
export function photoFileProblem(file: { type: string; name: string }): string | null {
  if (PHOTO_TYPES.has(file.type)) return null;
  // Some systems give a HEIC photo no type at all.
  if (!file.type && /\.(heic|heif)$/i.test(file.name)) return null;
  return PHOTO_TYPE_PROBLEM;
}

/** Open a file as the browser sees it, turned the right way up (the browser applies the camera's orientation). */
export async function openPhoto(file: Blob): Promise<OpenedPhoto> {
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.decoding = "async";
  img.src = url;
  try {
    await img.decode();
  } catch {
    URL.revokeObjectURL(url);
    throw new Error(PHOTO_OPEN_PROBLEM);
  }
  if (!img.naturalWidth || !img.naturalHeight) {
    URL.revokeObjectURL(url);
    throw new Error(PHOTO_OPEN_PROBLEM);
  }
  return { source: img, url, size: { width: img.naturalWidth, height: img.naturalHeight } };
}

const toBlob = (canvas: HTMLCanvasElement, type: string, quality: number) => new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));

/** Draw the crop at most 1600 pixels on its longest side and save it under the cap: lower quality first, then smaller. */
export async function savePhoto(photo: OpenedPhoto, rect: Rect): Promise<SavedPhoto> {
  for (const attempt of encodeAttempts(PRODUCT_IMAGE_LONG_SIDE)) {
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
    if (blob && (blob.type === "image/webp" || blob.type === "image/jpeg") && blob.size <= PRODUCT_IMAGE_MAX_BYTES) return { blob, width: out.width, height: out.height };
  }
  throw new Error(PHOTO_SAVE_PROBLEM);
}

/** A photo's address in the back office, through its own API proxy. */
export const photoSrc = (url: string) => `/api${url}`;
