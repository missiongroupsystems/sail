import { PageHeader } from "@sail/ui";
import type { ReactNode } from "react";
import { SubNav } from "@/components/backoffice/SubNav";
import { ExportProductsLink } from "@/components/backoffice/ExportProductsLink";
import { MENU_TABS } from "@/lib/nav";

export const metadata = { title: "Menu" };

export default function MenuLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <PageHeader
        title="Menu"
        tabs={<SubNav tabs={MENU_TABS} label="Menu sections" />}
        actions={<ExportProductsLink />}
      />
      {children}
    </>
  );
}
