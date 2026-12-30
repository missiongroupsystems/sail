import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { PRODUCT_NAME } from "@/lib/brand";

/** The `(customer)` route group: the customer display, a full-screen page facing the customer on a tablet or a second screen. */
export const metadata: Metadata = {
  title: `${PRODUCT_NAME} customer display`,
  description: `${PRODUCT_NAME} customer display`,
  formatDetection: { telephone: false, address: false, email: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover",
};

export default function CustomerLayout({ children }: { children: ReactNode }) {
  return <div className="pos-touch h-dvh w-full overflow-hidden bg-bg text-ink">{children}</div>;
}
