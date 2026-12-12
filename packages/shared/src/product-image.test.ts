import { describe, expect, it } from "vitest";
import { imageDimensions, PRODUCT_IMAGE_MAX_BYTES, PRODUCT_IMAGE_SIZE_PROBLEM, PRODUCT_IMAGE_TYPE_PROBLEM, productImageProblem, sniffImageType } from "./product-image.js";

/** A JPEG's headers for a picture of `width` by `height`: start of image, an APP0 segment, a baseline frame header, end. */
function jpeg(width: number, height: number, pad = 0): Uint8Array {
  const app0 = [0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00];
  const sof = [0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01];
  return new Uint8Array([0xff, 0xd8, ...app0, ...sof, ...new Array<number>(pad).fill(0), 0xff, 0xd9]);
}
const riff = (chunk: string, body: number[]) => new Uint8Array([..."RIFF"].map((c) => c.charCodeAt(0)).concat([0, 0, 0, 0], [..."WEBP"].map((c) => c.charCodeAt(0)), [...chunk].map((c) => c.charCodeAt(0)), [0, 0, 0, 0], body));

describe("a product's photo", () => {
  it("is known as JPEG or WebP by its bytes, whatever it is called", () => {
    expect(sniffImageType(jpeg(10, 10))).toBe("image/jpeg");
    expect(sniffImageType(riff("VP8 ", new Array(14).fill(0)))).toBe("image/webp");
    expect(sniffImageType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBeNull();
    expect(sniffImageType(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>"))).toBeNull();
    expect(sniffImageType(new Uint8Array())).toBeNull();
  });

  it("reads its size from a JPEG frame header, past the segments before it", () => {
    expect(imageDimensions(jpeg(1600, 1200))).toEqual({ width: 1600, height: 1200 });
    expect(imageDimensions(jpeg(1, 300))).toEqual({ width: 1, height: 300 });
    // Cut short before the frame header: no size.
    expect(imageDimensions(jpeg(1600, 1200).slice(0, 22))).toBeNull();
  });

  it("reads its size from each kind of WebP", () => {
    // Lossy: frame tag, start code, 14-bit sizes.
    expect(imageDimensions(riff("VP8 ", [0, 0, 0, 0x9d, 0x01, 0x2a, 1600 & 0xff, 1600 >> 8, 900 & 0xff, 900 >> 8]))).toEqual({ width: 1600, height: 900 });
    // Lossless: 1200 x 1200 is stored as 1199 and 1199.
    const w = 1199, h = 1199;
    expect(imageDimensions(riff("VP8L", [0x2f, w & 0xff, ((w >> 8) & 0x3f) | ((h & 0x03) << 6), (h >> 2) & 0xff, (h >> 10) & 0x0f]))).toEqual({ width: 1200, height: 1200 });
    // Extended: 24-bit sizes less one.
    expect(imageDimensions(riff("VP8X", [0, 0, 0, 0, 0x3f, 0x06, 0, 0xaf, 0x04, 0]))).toEqual({ width: 1600, height: 1200 });
  });

  it("is refused past 400 KB, when it is not a JPEG or WebP, and when a side is past 4096 pixels", () => {
    expect(productImageProblem(jpeg(800, 600))).toBeNull();
    expect(productImageProblem(jpeg(800, 600, PRODUCT_IMAGE_MAX_BYTES))).toBe(PRODUCT_IMAGE_SIZE_PROBLEM);
    expect(productImageProblem(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]))).toBe(PRODUCT_IMAGE_TYPE_PROBLEM);
    expect(productImageProblem(jpeg(5000, 100))).toMatch(/at most 4096 pixels/);
  });
});
