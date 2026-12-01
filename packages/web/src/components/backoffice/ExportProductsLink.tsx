"use client";

import { LinkButton } from "@sail/ui";
import { useCan } from "@/lib/can";

/** The catalogue as CSV (exports.products_csv): left out for a role below it, as the Import tab is. */
export function ExportProductsLink() {
  if (!useCan("exports.products_csv").ok) return null;
  return (
    <LinkButton size="sm" href="/api/v1/exports/products.csv" download="products.csv">
      Export products CSV
    </LinkButton>
  );
}
