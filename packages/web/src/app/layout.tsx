import type { Metadata, Viewport } from "next";
import { localeFromAcceptLanguage } from "@sail/ui";
import { headers } from "next/headers";
import type { ReactNode } from "react";
import { getTheme } from "@/lib/api.server";
import { fontClassNames } from "@/lib/fonts";
import { PRODUCT_ICON, PRODUCT_NAME } from "@/lib/brand";
import { SystemThemeScript } from "@/components/SystemThemeScript";
import { StationThemeScript } from "@/pos/lib/StationThemeScript";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: PRODUCT_NAME, template: `%s · ${PRODUCT_NAME}` },
  description: `${PRODUCT_NAME} back office`,
  // A downstream brand's icon in place of the sail (app/icon.svg); stock Sail adds nothing here.
  ...(PRODUCT_ICON ? { icons: { icon: PRODUCT_ICON } } : {}),
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  const [theme, requestHeaders] = await Promise.all([getTheme(), headers()]);
  // The browser's language until a signed-in surface knows the merchant's (LocaleProvider then sets it).
  const lang = localeFromAcceptLanguage(requestHeaders.get("accept-language")) ?? "en";
  return (
    <html lang={lang} data-theme={theme === "service" ? "service" : undefined} data-theme-choice={theme === "system" ? "system" : undefined} className={fontClassNames} suppressHydrationWarning>
      <head>
        {/* Before the station's script, which puts a POS or kitchen display back on its own theme. */}
        <SystemThemeScript />
        <StationThemeScript />
      </head>
      <body className="bg-bg font-sans text-ink antialiased">{children}</body>
    </html>
  );
}
