import { describe, expect, it } from "vitest";
import { LOGO_MAX_BYTES, LOGO_SIZE_PROBLEM, LOGO_TYPE_PROBLEM, logoFileProblem, logoUrlProblem } from "./logo.js";

/** A base64 data URL of `bytes` bytes of the given type. */
const dataUrl = (type: string, bytes: number) => `data:${type};base64,${Buffer.alloc(bytes, 7).toString("base64")}`;

describe("a brand's logo", () => {
  it("takes a PNG, JPEG, WebP or SVG file of up to 100 KB", () => {
    for (const type of ["image/png", "image/jpeg", "image/webp", "image/svg+xml"]) expect(logoFileProblem({ type, size: LOGO_MAX_BYTES })).toBeNull();
    expect(logoFileProblem({ type: "image/png", size: LOGO_MAX_BYTES + 1 })).toBe(LOGO_SIZE_PROBLEM);
    expect(logoFileProblem({ type: "image/gif", size: 10 })).toBe(LOGO_TYPE_PROBLEM);
    expect(logoFileProblem({ type: "application/pdf", size: 10 })).toBe(LOGO_TYPE_PROBLEM);
  });
  it("checks a data URL by the size of the image it holds, to the byte", () => {
    // 100 KB is not a multiple of 3, so the last base64 group carries padding.
    expect(logoUrlProblem(dataUrl("image/png", LOGO_MAX_BYTES))).toBeNull();
    expect(logoUrlProblem(dataUrl("image/png", LOGO_MAX_BYTES + 1))).toBe(LOGO_SIZE_PROBLEM);
    expect(logoUrlProblem(dataUrl("image/svg+xml", 300))).toBeNull();
    expect(logoUrlProblem(dataUrl("image/gif", 300))).toBe(LOGO_TYPE_PROBLEM);
    expect(logoUrlProblem("data:text/html;base64,PGI+PC9iPg==")).toBe(LOGO_TYPE_PROBLEM);
    expect(logoUrlProblem("data:image/svg+xml,<svg/>")).toBe(LOGO_TYPE_PROBLEM);
  });
  it("takes an https address, and nothing else", () => {
    expect(logoUrlProblem("https://images.example.com/logo.png")).toBeNull();
    expect(logoUrlProblem("http://images.example.com/logo.png")).toBe("Use a full https:// image address");
    expect(logoUrlProblem("javascript:alert(1)")).toBe("Use a full https:// image address");
    expect(logoUrlProblem(`https://example.com/${"a".repeat(2048)}`)).toMatch(/at most 2048 characters/);
  });
});
