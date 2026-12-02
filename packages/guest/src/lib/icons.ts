import type { Metadata } from "next";
import type { GuestExtensions } from "../extensions/types";

/** Where the generated initial is served (app/brand-icon.svg) when a brand names no icon of its own. */
export const INITIAL_ICON_PATH = "/brand-icon.svg";

/**
 * A downstream brand's icon, as the web app's (packages/web/src/lib/brand.ts): its own, or its initial; undefined in
 * stock Sail, which keeps the sail.
 */
export function brandIcon(brand: GuestExtensions["brand"]): string | undefined {
  return brand ? brand.icon || INITIAL_ICON_PATH : undefined;
}

/**
 * The browser-tab and home-screen icons: the brand's icon when there is one, otherwise none here, so Sail's own
 * (app/icon.svg) stays. Next uses the file icon only when the metadata names no icons.
 */
export function iconMetadata(icon: string | undefined): Pick<Metadata, "icons"> {
  return icon ? { icons: { icon, apple: icon } } : {};
}
