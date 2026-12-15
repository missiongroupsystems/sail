import assert from "node:assert/strict";
import { test } from "node:test";
import { clampCrop, cropRect, cropSize, encodeAttempts, initialCrop, MAX_ZOOM, outputSize, panBy, placement, previewSize, ratioOf, sameShape, zoomTo, type Rect, type Size } from "./photo-crop";

const landscape: Size = { width: 4000, height: 3000 };
const portrait: Size = { width: 3000, height: 4000 };
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, `${a} is not ${b}`);
const inside = (img: Size, r: Rect) => assert.ok(r.x >= -1e-9 && r.y >= -1e-9 && r.x + r.width <= img.width + 1e-9 && r.y + r.height <= img.height + 1e-9, `${JSON.stringify(r)} leaves the photo`);

test("the editor shows a 48 MP photo as a copy 2000 pixels on its longest side, and a small one as it is", () => {
  assert.deepEqual(previewSize({ width: 8000, height: 6000 }), { width: 2000, height: 1500 });
  assert.deepEqual(previewSize({ width: 6000, height: 8000 }), { width: 1500, height: 2000 });
  assert.deepEqual(previewSize({ width: 9000, height: 1 }), { width: 2000, height: 1 }, "never thinner than a pixel");
  assert.equal(previewSize({ width: 2000, height: 1500 }), null);
  assert.equal(previewSize({ width: 1600, height: 1200 }), null);
});

test("a preview copy turned on its side (the camera's orientation ignored) is not the photo's shape; a rounded one is", () => {
  const photo = { width: 8000, height: 6000 };
  assert.equal(sameShape(photo, { width: 2000, height: 1500 }), true);
  assert.equal(sameShape(photo, { width: 2000, height: 1501 }), true, "a pixel of rounding");
  assert.equal(sameShape({ width: 6001, height: 8000 }, { width: 1500, height: 2000 }), true);
  assert.equal(sameShape(photo, { width: 2000, height: 2667 }), false, "decoded as it lies, 6000 by 8000");
  assert.equal(sameShape(photo, { width: 6000, height: 8000 }), false, "the resize ignored too");
  assert.equal(sameShape(photo, { width: 8000, height: 6000 }), true, "the resize ignored, the right way up");
});

test("at zoom 1 the crop is the largest of its shape inside the photo, centred", () => {
  assert.deepEqual(cropRect(landscape, ratioOf("4:3"), initialCrop(landscape)), { x: 0, y: 0, width: 4000, height: 3000 });
  assert.deepEqual(cropRect(landscape, ratioOf("1:1"), initialCrop(landscape)), { x: 500, y: 0, width: 3000, height: 3000 });
  assert.deepEqual(cropRect(landscape, ratioOf("16:9"), initialCrop(landscape)), { x: 0, y: 375, width: 4000, height: 2250 });
  assert.deepEqual(cropRect(portrait, ratioOf("4:3"), initialCrop(portrait)), { x: 0, y: 875, width: 3000, height: 2250 });
});

test("zooming in shows less of the photo; zoom stays between 1 and the most", () => {
  assert.deepEqual(cropSize(landscape, 1, 2), { width: 1500, height: 1500 });
  assert.equal(clampCrop(landscape, 1, { zoom: 0.2, cx: 0, cy: 0 }).zoom, 1);
  assert.equal(clampCrop(landscape, 1, { zoom: 99, cx: 0, cy: 0 }).zoom, MAX_ZOOM);
});

test("a crop never leaves the photo, however far it is dragged", () => {
  const ratio = ratioOf("1:1");
  let crop = initialCrop(landscape);
  crop = panBy(landscape, ratio, crop, 10_000, 0, 400);
  assert.equal(cropRect(landscape, ratio, crop).x, 0, "dragged right as far as it goes: the left edge shows");
  crop = panBy(landscape, ratio, crop, -10_000, -10_000, 400);
  const r = cropRect(landscape, ratio, crop);
  assert.equal(r.x + r.width, 4000, "and left as far as it goes: the right edge");
  assert.equal(r.y, 0, "at zoom 1 a square of a landscape photo has nowhere to go up or down");
  for (const [dx, dy, zoom] of [[37, -12, 1.3], [-500, 800, 3.7], [0, 0, 4]] as const) inside(landscape, cropRect(landscape, ratio, panBy(landscape, ratio, { ...crop, zoom }, dx, dy, 320)));
});

test("the photo follows the pointer: a drag right moves the crop left by the drag in source pixels", () => {
  const ratio = ratioOf("4:3");
  const zoomed = { zoom: 2, cx: 2000, cy: 1500 };
  // At zoom 2 the crop is 2000 wide; on a 500-pixel frame one frame pixel is 4 source pixels.
  const moved = panBy(landscape, ratio, zoomed, 50, -25, 500);
  near(moved.cx, 2000 - 200);
  near(moved.cy, 1500 + 100);
});

test("zooming keeps the point under the pointer where it is", () => {
  const ratio = ratioOf("4:3");
  const start = initialCrop(landscape);
  const focus = { x: 0.25, y: 0.75 };
  const before = cropRect(landscape, ratio, start);
  const after = cropRect(landscape, ratio, zoomTo(landscape, ratio, start, 2, focus));
  near(before.x + focus.x * before.width, after.x + focus.x * after.width);
  near(before.y + focus.y * before.height, after.y + focus.y * after.height);
  near(after.width, 2000);
  // Zooming out at an edge pulls the crop back inside the photo.
  inside(landscape, cropRect(landscape, ratio, zoomTo(landscape, ratio, { zoom: 4, cx: 3800, cy: 2900 }, 1.5, { x: 1, y: 1 })));
});

test("changing the shape keeps the zoom and centre where the photo allows", () => {
  const crop = { zoom: 2, cx: 1000, cy: 1500 };
  const square = clampCrop(landscape, ratioOf("1:1"), crop);
  assert.equal(square.zoom, 2);
  near(square.cx, 1000);
  const wide = clampCrop(landscape, ratioOf("16:9"), { zoom: 1, cx: 1000, cy: 1500 });
  near(wide.cx, 2000);
});

test("the crop fills the frame exactly: drawn at the frame's scale, offset by the crop's corner", () => {
  const ratio = ratioOf("1:1");
  const p = placement(landscape, ratio, initialCrop(landscape), 300);
  // The square is 3000 wide from x = 500: drawn at a tenth, the photo is 400 by 300, 50 to the left of the frame.
  for (const [k, v] of Object.entries({ x: -50, y: 0, width: 400, height: 300 })) near(p[k as keyof Rect], v);
});

test("a saved photo's longest side is at most the limit, and a small one is never enlarged", () => {
  assert.deepEqual(outputSize({ width: 4000, height: 3000 }, 1600), { width: 1600, height: 1200 });
  assert.deepEqual(outputSize({ width: 2250, height: 4000 }, 1600), { width: 900, height: 1600 });
  assert.deepEqual(outputSize({ width: 800, height: 600 }, 1600), { width: 800, height: 600 });
  assert.deepEqual(outputSize({ width: 0.4, height: 0.3 }, 1600), { width: 1, height: 1 });
});

test("under the cap: the quality comes down before the picture gets smaller", () => {
  const tries = encodeAttempts(1600);
  assert.deepEqual(tries[0], { longSide: 1600, quality: 0.86 });
  assert.ok(tries.slice(0, 3).every((t) => t.longSide === 1600));
  assert.ok(tries.at(-1)!.longSide < 1600);
});

test("a saved photo carries its small copy for the POS buttons: the same crop, at most 320 pixels a side and 60 KB", async () => {
  const { savePhoto } = await import("./photo-file");
  // A stand-in canvas: its encoded size grows with its area, so the photo shrinks to fit 400 KB and the copy fits 60 KB.
  const drawn: Size[] = [];
  const canvas = () => {
    const c = { width: 0, height: 0, getContext: () => ({ fillRect() {}, drawImage() {}, set fillStyle(_: string) {}, set imageSmoothingEnabled(_: boolean) {}, set imageSmoothingQuality(_: string) {} }), toBlob: (done: (b: Blob) => void, type: string) => (drawn.push({ width: c.width, height: c.height }), done(new Blob([new Uint8Array(Math.round(c.width * c.height * 0.5))], { type }))) };
    return c;
  };
  const was = (globalThis as { document?: unknown }).document;
  (globalThis as { document?: unknown }).document = { createElement: canvas };
  try {
    const saved = await savePhoto({ source: {} as CanvasImageSource, url: "blob:x", size: landscape }, { x: 0, y: 0, width: 4000, height: 3000 });
    assert.ok(saved.blob.size <= 400 * 1024 && saved.width <= 1600);
    assert.ok(saved.small, "a small copy");
    assert.deepEqual({ width: saved.small.width, height: saved.small.height }, { width: 320, height: 240 });
    assert.ok(saved.small.blob.size <= 60 * 1024);
    assert.equal(saved.small.blob.type, "image/webp");
  } finally {
    (globalThis as { document?: unknown }).document = was;
  }
});
