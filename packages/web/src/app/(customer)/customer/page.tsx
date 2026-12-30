"use client";

import dynamic from "next/dynamic";

// The display reads localStorage on boot, so it renders only in the browser.
const CustomerApp = dynamic(() => import("@/customer/CustomerApp"), { ssr: false, loading: () => null });

export default function CustomerPage() {
  return <CustomerApp />;
}
