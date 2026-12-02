import type { Metadata } from "next";

/**
 * The browser-tab and home-screen icons: a downstream brand's icon when it names one (SAIL_EXTENSIONS), otherwise none
 * here, so Sail's own (app/icon.svg) stays. Next uses the file icon only when the metadata names no icons.
 */
export function iconMetadata(brandIcon: string | undefined): Pick<Metadata, "icons"> {
  return brandIcon ? { icons: { icon: brandIcon, apple: brandIcon } } : {};
}
