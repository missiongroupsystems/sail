import extensions from "@sail/extensions";

export { initialIcon } from "@sail/ui/initial-icon";

/** The product's name: Sail's, unless a downstream build names its own (extensions/types.ts). */
export const PRODUCT_NAME = extensions.brand?.name ?? "Sail";

/** The downstream product's mark, null when it names none; undefined in stock Sail, which keeps the sail. */
export const PRODUCT_MARK = extensions.brand ? (extensions.brand.mark ?? null) : undefined;

/** Where the generated initial is served (app/brand-icon.svg) when a brand names no icon of its own. */
export const INITIAL_ICON_PATH = "/brand-icon.svg";

/**
 * The downstream product's icon for the browser tab, the home screen and the POS app: its own, or its initial; undefined
 * in stock Sail, which keeps the sail icons.
 */
export const PRODUCT_ICON = extensions.brand ? (extensions.brand.icon ?? INITIAL_ICON_PATH) : undefined;
