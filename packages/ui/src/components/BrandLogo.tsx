import { cx } from "../lib/cx";

/**
 * A brand's logo in a fixed square slot: contained (never stretched or cropped), with no border or shadow. It is
 * decoration beside the brand's name, so it says nothing to a screen reader. With no logo it renders nothing, so the
 * name sits exactly where it would without one.
 */
export function BrandLogo({ src, size, className }: { src: string | null | undefined; size: number; className?: string }) {
  if (!src) return null;
  return <img src={src} alt="" width={size} height={size} data-brand-logo="" className={cx("shrink-0 object-contain", className)} style={{ width: size, height: size }} />;
}
