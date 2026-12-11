"use client";

import { Button, DataTable, EmptyState, Switch, type DataTableColumn, Pill } from "@sail/ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { CellWithLogo, Quiet, TwoLine } from "@/components/office/parts";
import { req } from "@/lib/api";
import { api } from "@/lib/api.browser";
import type { Brand, Outlet } from "@/lib/api/types";
import { summariseHours } from "@/lib/hours";
import { keys } from "@/lib/query";
import { useSession } from "@/lib/session-context";
import { OutletSheet, type OutletSheetState } from "./OutletSheet";
import { useCan } from "@/lib/can";

/** Registration columns are headed with the merchant's own labels. */
const outletColumns = (labels: { business: string; tax: string }, brandOf: Map<string, Brand>, showBrand: boolean): DataTableColumn<Outlet>[] => [
  { key: "name", header: "Name", sortable: true, isRowHeader: true, width: "1.4fr", render: (o) => <TwoLine primary={o.archived ? <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">{o.name}<Pill size="sm" tone="neutral">Archived</Pill></span> : o.name} /> },
  // One brand would repeat on every row: the column shows only when there is a brand to tell apart.
  ...(showBrand ? [{ key: "brand_id", header: "Brand", sortable: true, sortValue: (o: Outlet) => brandOf.get(o.brand_id)?.name ?? "", render: (o: Outlet) => <span className="text-ink-2"><CellWithLogo logo={brandOf.get(o.brand_id)?.logo_url}>{brandOf.get(o.brand_id)?.name ?? "—"}</CellWithLogo></span> } satisfies DataTableColumn<Outlet>] : []),
  { key: "address", header: "Address", render: (o) => <Quiet>{o.address ?? "—"}</Quiet> },
  { key: "phone", header: "Phone", render: (o) => (o.phone ? <span className="tabular">{o.phone}</span> : <Quiet>—</Quiet>) },
  { key: "business_registration_no", header: labels.business, render: (o) => (o.business_registration_no ? <span className="tabular whitespace-nowrap">{o.business_registration_no}</span> : <Quiet>—</Quiet>) },
  { key: "tax_registration_no", header: labels.tax, render: (o) => (o.tax_registration_no ? <span className="tabular whitespace-nowrap">{o.tax_registration_no}</span> : <Quiet>—</Quiet>) },
  { key: "business_day_cutoff", header: "Day ends", sortable: true, render: (o) => <span className="tabular">{o.business_day_cutoff ?? "Merchant default"}</span> },
  { key: "hours", header: "Hours", render: (o) => <Quiet>{summariseHours(o.hours)}</Quiet> },
];

export function OutletsView({ initialOutlets, initialBrands }: { initialOutlets: Outlet[]; /** Read with the outlets, so the Brand column is there from the first paint. */ initialBrands: Brand[] }) {
  const canCreate = useCan("outlets.create");
  const { business_registration_label, tax_registration_label } = useSession().merchant.settings;
  const brands = useQuery({ queryKey: keys.brands(true), queryFn: () => req(api.GET("/v1/brands", { params: { query: { include_archived: "true" } } })).then((r) => r.data), initialData: initialBrands });
  const [showArchived, setShowArchived] = useState(false);
  const [sheet, setSheet] = useState<OutletSheetState>(null);

  const outlets = useQuery({
    queryKey: keys.outlets(true),
    queryFn: () => req(api.GET("/v1/outlets", { params: { query: { include_archived: "true" } } })).then((r) => r.data),
    initialData: initialOutlets,
  });

  const rows = outlets.data.filter((o) => showArchived || !o.archived);
  const archivedCount = outlets.data.filter((o) => o.archived).length;
  // Archived brands still name the outlets that point at one, but only live brands (or a row on another) call for the column.
  const live = brands.data.filter((b) => !b.archived);
  const showBrand = live.length > 1 || rows.some((o) => o.brand_id !== live[0]?.id);
  const columns = outletColumns({ business: business_registration_label, tax: tax_registration_label }, new Map(brands.data.map((b) => [b.id, b])), showBrand);

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-[14px] text-ink-2">
          {rows.length} {rows.length === 1 ? "outlet" : "outlets"}
          {!showArchived && archivedCount ? ` · ${archivedCount} archived` : ""}
        </p>
        <div className="flex flex-wrap items-center gap-4">
          <Switch isSelected={showArchived} onChange={setShowArchived} className="min-h-11 py-0">
            Show archived
          </Switch>
          {canCreate.ok ? (
            <Button size="sm" variant="primary" onPress={() => setSheet({ mode: "create" })}>
            Add outlet
          </Button>
          ) : null}
        </div>
      </div>

      <DataTable
        aria-label="Outlets"
        columns={columns}
        rows={rows}
        rowKey={(o) => o.id}
        defaultSort={{ column: "name", direction: "ascending" }}
        onRowAction={(o) => setSheet({ mode: "edit", outlet: o })}
        rowClassName={(o) => (o.archived ? "text-ink-2" : undefined)}
        emptyState={<EmptyState variant="centred" title="No outlets yet" hint="Select Add outlet to create the first one." />}
      />

      <OutletSheet state={sheet} onClose={() => setSheet(null)} />
    </>
  );
}
