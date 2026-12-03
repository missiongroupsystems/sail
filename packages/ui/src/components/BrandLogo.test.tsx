import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The package has no DOM to fire an image's error event in, so BrandLogo runs as a plain function against one held
 * state cell: the error handler it hands the <img> is called as the browser would call it, and it renders again.
 */
const cell: { value: unknown; set: boolean } = { value: undefined, set: false };
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (initial: unknown) => {
    if (!cell.set) Object.assign(cell, { value: initial, set: true });
    return [cell.value, (v: unknown) => (cell.value = v)];
  },
}));
const { BrandLogo } = await import("./BrandLogo");

const A = "https://images.example.com/a.png";
const B = "https://images.example.com/b.png";
type Img = ReactElement<{ src: string; onError: () => void }>;
const render = (src: string | null) => BrandLogo({ src, size: 36 }) as Img | null;

beforeEach(() => Object.assign(cell, { value: undefined, set: false }));

describe("BrandLogo", () => {
  it("is the image in its square slot", () => {
    const html = renderToStaticMarkup(render(A));
    expect(html).toContain(`src="${A}"`);
    expect(html).toContain('width="36"');
    expect(html).toContain("width:36px;height:36px");
  });

  it("renders nothing, not even an empty slot, when the image fails to load", () => {
    render(A)!.props.onError();
    expect(render(A)).toBeNull();
    expect(renderToStaticMarkup(render(A))).toBe("");
  });

  it("shows a new logo after the old one failed, and a failed one stays hidden", () => {
    render(A)!.props.onError();
    expect(render(B)?.props.src).toBe(B);
    render(B)!.props.onError();
    expect(render(B)).toBeNull();
  });

  it("renders nothing without a logo", () => {
    expect(render(null)).toBeNull();
  });
});
