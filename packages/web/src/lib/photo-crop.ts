/**
 * The photo editor's arithmetic, in the source image's own pixels. A crop is a zoom and the point the frame is centred
 * on; at zoom 1 the frame covers as much of the photo as its shape allows, and zooming in shows less. Every crop that
 * comes out of here lies wholly inside the photo, so the frame never shows anything but the photo.
 */

export type Size = { width: number; height: number };
export type Rect = { x: number; y: number; width: number; height: number };
/** `cx`, `cy`: the centre of the crop, in source pixels. */
export type Crop = { zoom: number; cx: number; cy: number };

export const ASPECTS = [
  { id: "1:1", ratio: 1 },
  { id: "4:3", ratio: 4 / 3 },
  { id: "16:9", ratio: 16 / 9 },
] as const;
export type AspectId = (typeof ASPECTS)[number]["id"];
export const DEFAULT_ASPECT: AspectId = "4:3";
export const ratioOf = (id: AspectId): number => ASPECTS.find((a) => a.id === id)!.ratio;

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 4;

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** The crop's size at a zoom: the largest rectangle of the ratio inside the photo, made smaller by the zoom. */
export function cropSize(img: Size, ratio: number, zoom: number): Size {
  const z = clamp(zoom, MIN_ZOOM, MAX_ZOOM);
  const width = Math.min(img.width, img.height * ratio);
  return { width: width / z, height: width / ratio / z };
}

/** The same crop, with its zoom in range and its centre moved just enough to keep it inside the photo. */
export function clampCrop(img: Size, ratio: number, crop: Crop): Crop {
  const zoom = clamp(crop.zoom, MIN_ZOOM, MAX_ZOOM);
  const s = cropSize(img, ratio, zoom);
  return { zoom, cx: clamp(crop.cx, s.width / 2, img.width - s.width / 2), cy: clamp(crop.cy, s.height / 2, img.height - s.height / 2) };
}

/** Where a new photo starts: as much of it as fits, centred. */
export const initialCrop = (img: Size): Crop => ({ zoom: 1, cx: img.width / 2, cy: img.height / 2 });

/** The part of the photo the crop takes, in source pixels. */
export function cropRect(img: Size, ratio: number, crop: Crop): Rect {
  const c = clampCrop(img, ratio, crop);
  const s = cropSize(img, ratio, c.zoom);
  return { x: c.cx - s.width / 2, y: c.cy - s.height / 2, width: s.width, height: s.height };
}

/** A drag of (dx, dy) pixels on a frame `frameWidth` wide: the photo follows the pointer, so the crop moves the other way. */
export function panBy(img: Size, ratio: number, crop: Crop, dx: number, dy: number, frameWidth: number): Crop {
  if (frameWidth <= 0) return clampCrop(img, ratio, crop);
  const perPixel = cropSize(img, ratio, crop.zoom).width / frameWidth;
  return clampCrop(img, ratio, { ...crop, cx: crop.cx - dx * perPixel, cy: crop.cy - dy * perPixel });
}

/**
 * Zoom to `zoom`, keeping the point under `focus` where it is (a fraction of the frame, from its top left: the pointer
 * for a wheel or a pinch, the middle for the slider and the keys).
 */
export function zoomTo(img: Size, ratio: number, crop: Crop, zoom: number, focus = { x: 0.5, y: 0.5 }): Crop {
  const before = cropRect(img, ratio, crop);
  const px = before.x + focus.x * before.width;
  const py = before.y + focus.y * before.height;
  const z = clamp(zoom, MIN_ZOOM, MAX_ZOOM);
  const after = cropSize(img, ratio, z);
  return clampCrop(img, ratio, { zoom: z, cx: px - focus.x * after.width + after.width / 2, cy: py - focus.y * after.height + after.height / 2 });
}

/** Where the photo sits in a frame `frameWidth` wide, so the crop fills it exactly: its offset and drawn size, in frame pixels. */
export function placement(img: Size, ratio: number, crop: Crop, frameWidth: number): Rect {
  const r = cropRect(img, ratio, crop);
  const scale = frameWidth / r.width;
  return { x: -r.x * scale, y: -r.y * scale, width: img.width * scale, height: img.height * scale };
}

/** The size the crop is saved at: its longest side at most `longSide`, never larger than the photo gives. */
export function outputSize(rect: Size, longSide: number): Size {
  const k = Math.min(1, longSide / Math.max(rect.width, rect.height));
  return { width: Math.max(1, Math.round(rect.width * k)), height: Math.max(1, Math.round(rect.height * k)) };
}

/** The editor shows a copy of the photo at most this many pixels on its longest side; the crop is saved from the original. */
export const PREVIEW_LONG_SIDE = 2000;

/** The size of the editor's copy of a photo, or null when the photo is small enough to show as it is. */
export function previewSize(img: Size, longSide = PREVIEW_LONG_SIDE): Size | null {
  if (Math.max(img.width, img.height) <= longSide) return null;
  return outputSize(img, longSide);
}

/**
 * Whether a preview copy has the photo's shape, to within a pixel of rounding. A browser that ignores the camera's
 * orientation while making the copy gives one turned on its side: the editor then shows the original instead.
 */
export function sameShape(photo: Size, preview: Size): boolean {
  return Math.abs(preview.width * photo.height - preview.height * photo.width) <= Math.max(photo.width, photo.height);
}

/** The tries, in order, for a saved photo under the size cap: a lower quality first, then a smaller picture. */
export function encodeAttempts(longSide: number): { longSide: number; quality: number }[] {
  const out: { longSide: number; quality: number }[] = [];
  for (const side of [longSide, Math.round(longSide * 0.8), Math.round(longSide * 0.6)]) for (const quality of [0.86, 0.78, 0.68]) out.push({ longSide: side, quality });
  return out;
}
