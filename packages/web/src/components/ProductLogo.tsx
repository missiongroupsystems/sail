import { cx, SailLogo, type SailLogoProps } from "@sail/ui";
import { PRODUCT_MARK, PRODUCT_NAME } from "@/lib/brand";

/**
 * The product's logo: Sail's, or a downstream build's name and mark (extensions/types.ts). `slot` gives the logo a
 * fixed width, Sail's own included, so what follows stands still whatever the name; a longer name truncates.
 */
export function ProductLogo({ slot, className, ...props }: Omit<SailLogoProps, "name" | "mark" | "fit"> & { slot?: string }) {
  return <SailLogo {...props} className={cx(className, slot)} name={PRODUCT_NAME} mark={PRODUCT_MARK} fit={slot !== undefined} />;
}
