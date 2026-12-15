import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { StationThemeScript } from "@/pos/lib/StationThemeScript";
import { PRODUCT_ICON, PRODUCT_NAME } from "@/lib/brand";

/**
 * The `(pos)` route group: a home-screen web app with no
 * back-office navigation. The page inside is client-rendered and long-lived.
 */
export const metadata: Metadata = {
  title: `${PRODUCT_NAME} POS`,
  description: `${PRODUCT_NAME} point of sale`,
  manifest: "/pos/manifest.webmanifest",
  appleWebApp: { capable: true, title: `${PRODUCT_NAME} POS`, statusBarStyle: "black-translucent" },
  formatDetection: { telephone: false, address: false, email: false },
  icons: { icon: PRODUCT_ICON ?? "/pos/icon.svg", apple: PRODUCT_ICON ?? "/pos/icon.svg" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover",
  // Day's background whatever the device's own setting: a station is Day until someone on it chooses otherwise.
  themeColor: "#f9f9f9",
};

export default function PosLayout({ children }: { children: ReactNode }) {
  return (
    <div className="pos-touch h-dvh w-full overflow-hidden bg-bg text-ink">
      <StationThemeScript />
      {children}
    </div>
  );
}
