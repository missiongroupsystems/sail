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
type Img = ReactElement<{ src: string; onError: () => void; ref: (el: Partial<HTMLImageElement> | null) => void }>;
const render = (src: string | null) => BrandLogo({ src, size: 36 }) as Img | null;

beforeEach(() => Object.assign(cell, { value: undefined, set: false }));

describe("BrandLogo", () => {
  it("is the image in its square slot", () => {
    const html = renderToStaticMarkup(render(A));
    expect(html).toContain(`src="${A}"`);
    expect(html).toContain('width="36"');
    expect(html).toContain("width:36px;height:36px");
  });

  it("wears one shape for every logo: contained in the square, small rounded corners, a transparent ground", () => {
    const cls = render(A)!.props as unknown as { className: string };
    expect(cls.className).toContain("object-contain");
    expect(cls.className).toContain("[border-radius:min(var(--radius-field),22%)]");
    expect(cls.className).toContain("bg-transparent");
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

  it("an image that failed before the page ran (server HTML, no error event to hear): nothing, and the caller is told", () => {
    const onFail = vi.fn();
    (BrandLogo({ src: A, size: 36, onFail }) as Img).props.ref({ complete: true, naturalWidth: 0 });
    expect(onFail).toHaveBeenCalledWith(A);
    expect(render(A)).toBeNull();
  });

  it("an image still loading, or loaded, at mount stays", () => {
    render(A)!.props.ref({ complete: false, naturalWidth: 0 });
    render(A)!.props.ref({ complete: true, naturalWidth: 36 });
    render(A)!.props.ref(null);
    expect(render(A)?.props.src).toBe(A);
  });

  it("after a failure at mount, a new address shows the new logo", () => {
    render(A)!.props.ref({ complete: true, naturalWidth: 0 });
    expect(render(A)).toBeNull();
    const next = render(B)!;
    expect(next.props.src).toBe(B);
    next.props.ref({ complete: false, naturalWidth: 0 });
    expect(render(B)?.props.src).toBe(B);
  });

  it("an SVG done loading with no width (a viewBox only, as Firefox reports it) stays: only its error event fails it", () => {
    const svg = `data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>')}`;
    for (const src of [svg, "https://images.example.com/mark.SVG?v=2#top"]) {
      Object.assign(cell, { value: undefined, set: false });
      const onFail = vi.fn();
      (BrandLogo({ src, size: 36, onFail }) as Img).props.ref({ complete: true, naturalWidth: 0 });
      expect(onFail).not.toHaveBeenCalled();
      expect(render(src)?.props.src).toBe(src);
    }
  });

  it("a non-SVG done loading with no width still fails, even with .svg only in its query", () => {
    const src = "https://images.example.com/mark.png?from=a.svg";
    render(src)!.props.ref({ complete: true, naturalWidth: 0 });
    expect(render(src)).toBeNull();
  });

  it("renders nothing without a logo", () => {
    expect(render(null)).toBeNull();
  });
});
