"use client";

import { Utensils } from "lucide-react";
import { cx } from "../lib/cx";
import { usePhotoLoad } from "../lib/use-photo-load";
import { Icon } from "./Icon";

export type ProductPhotoProps = {
  /** The photo's address; none, or one that fails to load when tried twice, shows the placeholder. */
  src: string | null | undefined;
  /** The square's side in px. */
  size: number;
  /** Size and corner classes, shared by the photo and the placeholder (`size-9 rounded-[8px]`). */
  className?: string;
  /** The placeholder's icon colour: tertiary ink by default; the POS buttons pass a lighter one (`text-tile-glyph`). */
  glyphClassName?: string;
};

/**
 * A product's square photo in a list or row. Without one it keeps the same square as a quiet placeholder: the fill
 * with a small utensils line icon, decorative, so a list that holds a photo slot never shows an empty gap.
 */
export function ProductPhoto({ src, size, className, glyphClassName = "text-ink-3" }: ProductPhotoProps) {
  const load = usePhotoLoad(src);
  if (src && !load.failed) {
    // A fixed size, so the row never moves as the photo arrives.
    return <img key={load.key} src={src} alt="" width={size} height={size} loading="lazy" decoding="async" onError={load.onError} className={cx("shrink-0 bg-surface-2 object-cover", className)} />;
  }
  return (
    <span aria-hidden data-photo-placeholder className={cx("flex shrink-0 items-center justify-center bg-surface-2", glyphClassName, className)}>
      <Icon icon={Utensils} size={Math.round(size * 0.4)} />
    </span>
  );
}
