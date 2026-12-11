"use client";

import { useState } from "react";
import { cx } from "../lib/cx";

/**
 * A brand's logo in a fixed square slot: contained (never stretched or cropped), with no border or shadow. Every logo
 * wears the same shape, so a round mark, a square mark and a wide wordmark read as one set side by side: the square,
 * with the field radius for its corners, capped at 22% of the side so a small logo is not rounded into a circle. The
 * ground is transparent, so a round mark with transparent corners still reads as round. It is
 * decoration beside the brand's name, so it says nothing to a screen reader. With no logo it renders nothing, so the
 * name sits exactly where it would without one; a logo that fails to load (a dead address) renders nothing too, never
 * the browser's broken-image icon, and `onFail` tells the caller so it can drop the space it kept for the logo.
 */
/** An SVG with only a viewBox can report no natural width once loaded (Firefox) though it shows, so it is never judged by width. */
const isSvg = (src: string) => /^data:image\/svg\+xml[;,]/i.test(src) || /\.svg$/i.test(src.split(/[?#]/)[0]!);

export function BrandLogo({ src, size, className, onFail }: { src: string | null | undefined; size: number; className?: string; onFail?: (src: string) => void }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (!src || failed === src) return null;
  const fail = () => {
    setFailed(src);
    onFail?.(src);
  };
  return (
    <img
      src={src}
      alt=""
      width={size}
      height={size}
      data-brand-logo=""
      // In server-rendered HTML the image can fail before the page hydrates, so its error event never reaches onError:
      // an image already done loading with no width failed (not an SVG, which relies on the error event alone).
      ref={(el) => {
        if (el?.complete && el.naturalWidth === 0 && !isSvg(src)) fail();
      }}
      onError={fail}
      className={cx("shrink-0 bg-transparent object-contain [border-radius:min(var(--radius-field),22%)]", className)}
      style={{ width: size, height: size }}
    />
  );
}
