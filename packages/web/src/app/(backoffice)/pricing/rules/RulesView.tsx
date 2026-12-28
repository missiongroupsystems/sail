"use client";

import { Badge, Button, DataTable, EmptyState, Eyebrow, Icon, InlineError, Money, SectionHeading, Select, type DataTableColumn, useLocale } from "@sail/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Info } from "lucide-react";
import { useMemo, useState } from "react";
import { label, LEVEL_LABEL, REPORT_CLASS_LABEL, ROLE_LABEL } from "@/components/backoffice/labels";
import { brandLeading } from "@/components/office/parts";
import { req, type ApiError } from "@/lib/api";
import { api } from "@/lib/api.browser";
import type { Brand, Category, CustomerGroup, Outlet, PricingRuleVersion, PricingValidationWarning } from "@/lib/api/types";
import { formatBps } from "@/lib/format";
import { keys } from "@/lib/query";
import { RuleSheet, type RuleSheetState } from "./RuleSheet";
import type { RuleBody } from "./rule-form";
import { appliesToBrand, groupVersions, listOf, orderAfterDrop, seenVersions, withPending, type RuleList, type RuleRow } from "./rule-order";
import { useCan } from "@/lib/can";
import { plural } from "@/components/backoffice/register";

export type { RuleRow };

const ALL_BRANDS = "__all__";

export function describeValue(b: RuleBody): string {
  const unit = (n: number) => (b.calc === "percent" ? formatBps(n) : undefined);
  if (b.value.type === "open") {
    const lo = b.value.min;
    const hi = b.value.max;
    return b.calc === "percent" ? `${formatBps(lo)}–${formatBps(hi)}, open` : "Open";
  }
  const amt = b.value.amount;
  if (b.calc === "percent") return unit(amt)!;
  return b.calc === "fixed_per_unit" ? "per unit" : "per order";
}

/** A listed rule is active unless it says otherwise: the pill marks the exception only. */
function statusBadge(v: PricingRuleVersion) {
  switch (v.status) {
    case "active":
      return null;
    case "scheduled":
      return <Badge tone="sent">Scheduled</Badge>;
    case "superseded":
      return <Badge>Superseded</Badge>;
    case "archived":
      return <Badge tone="alert">Archived</Badge>;
  }
}

export function describeScope(b: RuleBody, categories: Category[]): string {
  switch (b.scope.type) {
    case "all":
      return "Everything";
    case "deposit":
      return "Deposit items";
    case "tags":
      return b.scope.tags.length === 1 ? `Tag: ${b.scope.tags[0]}` : `${b.scope.match === "all" ? "All tags" : "Any tag"}: ${b.scope.tags.join(", ")}`;
    case "products":
      return `${b.scope.product_ids.length} ${b.scope.product_ids.length === 1 ? "product" : "products"}`;
    case "categories": {
      const names = b.scope.category_ids.map((id) => categories.find((c) => c.id === id)?.name ?? "?");
      return names.length > 3 ? `${names.slice(0, 3).join(", ")} +${names.length - 3}` : names.join(", ");
    }
  }
}

export function RulesView({ initialVersions, outlets, brands, categories, groups }: { initialVersions: PricingRuleVersion[]; outlets: Outlet[]; brands: Brand[]; categories: Category[]; groups: CustomerGroup[] }) {
  const canCreate = useCan("pricing_rules.create_version");
  const canReorder = useCan("pricing_rules.reorder").ok;
  const canValidate = useCan("pricing_rules.validate").ok;
  const { stamp, businessDay, isoDate } = useLocale();
  const qc = useQueryClient();
  const [sheet, setSheet] = useState<RuleSheetState>(null);
  const [showArchived, setShowArchived] = useState(false);
  const liveBrands = brands.filter((b) => !b.archived);
  const [chosenBrand, setBrandId] = useState<string | null>(null);
  // A choice only counts while there is more than one brand to choose from (the filter shows only then).
  const brandId = liveBrands.length > 1 ? chosenBrand : null;
  // The order the person just dropped (the whole list's), shown until the register's answer is read back.
  const [pending, setPending] = useState<{ kind: "fee" | "discount"; list: RuleList; order: string[] } | null>(null);

  const versions = useQuery({
    queryKey: keys.pricingRules,
    queryFn: () => req(api.GET("/v1/pricing-rules")).then((r) => r.data),
    initialData: initialVersions,
  });
  const validation = useQuery({
    queryKey: keys.pricingValidation,
    queryFn: () => req(api.POST("/v1/pricing-rules/validate", { body: {} })).then((r) => r.data.warnings),
    // The checks are a Manager's: below that they are left out rather than shown as a refusal.
    enabled: canValidate,
    staleTime: 30_000,
  });

  const rows = useMemo(() => groupVersions(versions.data).filter((r) => (showArchived || r.current.status !== "archived") && appliesToBrand(r, brandId)), [versions.data, showArchived, brandId]);
  const archivedCount = useMemo(() => groupVersions(versions.data).filter((r) => r.current.status === "archived" && appliesToBrand(r, brandId)).length, [versions.data, brandId]);
  const fees = rows.filter((r) => r.body.kind === "fee").length;

  const reorder = useMutation<unknown, ApiError, { kind: "fee" | "discount"; list: RuleList; order: string[] }>({
    mutationFn: ({ kind, order }) => req(api.POST("/v1/pricing-rules/order", { body: { kind, order, seen: seenVersions(versions.data, kind) } })),
    onMutate: (v) => setPending(v),
    onSettled: async () => {
      // A refused order (someone else saved meanwhile) reloads the list as the register has it.
      await qc.invalidateQueries({ queryKey: keys.pricingRules });
      await qc.invalidateQueries({ queryKey: keys.pricingValidation });
      setPending(null);
    },
  });
  /** The shown rows of one list, in the order just dropped while it is being saved. */
  const rowsOf = (list: RuleList) => {
    const shown = rows.filter((r) => listOf(r.body) === list);
    return pending?.list === list ? withPending(shown, pending.order) : shown;
  };
  const live = (r: RuleRow) => r.current.status !== "archived";
  /** One list's table: its rows can be dragged within it, never into another list, which the register applies apart. */
  const table = (list: RuleList, title: string) => {
    const shown = rowsOf(list);
    const draggable = canReorder && shown.filter(live).length > 1;
    return (
      <DataTable
        aria-label={title}
        columns={columns}
        rows={shown}
        rowKey={(r) => r.rule_key}
        steadyColumns
        onRowAction={(r) => setSheet({ mode: "edit", row: r })}
        rowClassName={(r) => (live(r) ? undefined : "text-ink-2")}
        onReorder={draggable ? (moved, target) => {
          if (reorder.isPending) return;
          // The whole list's new order, hidden rules included: only the dragged rule moves.
          const next = orderAfterDrop(versions.data, moved.rule_key, target.row.rule_key, target.position);
          if (next) reorder.mutate(next);
        } : undefined}
        canReorderRow={live}
        reorderDisabled={reorder.isPending}
        rowLabel={(r) => r.body.name}
      />
    );
  };

  const columns: DataTableColumn<RuleRow>[] = [
    {
      key: "name",
      header: "Name",
      isRowHeader: true,
      // The Fees and Discounts tables share one set of column widths, so their columns line up; a long name wraps
      // inside its own column rather than running over the next.
      width: "30%",
      className: "whitespace-normal!",
      // The rows run in the order the register applies them, set by dragging; a status pill shows only when the
      // rule is not simply active, and a version waiting to take over is said under the name (E-N11).
      render: (r) => {
        const later = r.versions.filter((v) => v.status === "scheduled" && v.version > r.current.version);
        return (
          <span className="flex flex-col items-start gap-0.5 leading-5">
            <span className="inline-flex flex-wrap items-center gap-2">
              <span className="text-ink">{r.body.name}</span>
              {statusBadge(r.current)}
            </span>
            {r.current.status === "scheduled" ? (
              <span className="text-[12.5px] leading-4 whitespace-nowrap text-ink-2 tabular" title={stamp(r.current.effective_from)}>
                from {businessDay(isoDate(new Date(r.current.effective_from)))}
              </span>
            ) : null}
            {later.map((v) => (
              <span key={v.version} className="text-[12.5px] leading-4 whitespace-nowrap text-status-sent tabular" title={stamp(v.effective_from)}>
                v{v.version} scheduled from {businessDay(isoDate(new Date(v.effective_from)))}
              </span>
            ))}
          </span>
        );
      },
    },
    {
      key: "value",
      header: "Value",
      width: "20%",
      // Left-aligned with the other words: a value is "25%" or "$5.00 per order", not a column of figures.
      className: "tabular whitespace-nowrap",
      render: (r) =>
        r.body.calc === "percent" || r.body.value.type === "open" ? (
          <span>{describeValue(r.body)}</span>
        ) : (
          <span>
            <Money cents={r.body.value.amount} /> <span className="text-caption text-ink-2">{describeValue(r.body)}</span>
          </span>
        ),
    },
    { key: "scope", header: "Applies to", width: "18%", render: (r) => <span className="text-ink-2">{describeScope(r.body, categories)}</span> },
    {
      key: "application",
      header: "How",
      width: "17%",
      render: (r) => (r.body.application === "auto" ? <span className="text-ink-2">Automatic</span> : <span className="text-ink-2">Manual · {label(ROLE_LABEL, r.body.min_role)}+</span>),
    },
    { key: "report_class", header: "Reports as", hideBelow: "xl", render: (r) => <span className="text-ink-2">{label(REPORT_CLASS_LABEL, r.body.report_class)}</span> },
  ];

  const warnings = validation.data ?? [];
  const blocking = warnings.filter((w) => w.severity === "blocking");
  const advisory = warnings.filter((w) => w.severity === "advisory");

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
        {/* Rules belong to the whole business; with more than one brand, the list can show only those that apply to one. */}
        {liveBrands.length > 1 ? (
          <Select
            aria-label="Brand"
            variant="toolbar"
            size="sm"
            selectedKey={brandId ?? ALL_BRANDS}
            onSelectionChange={(k) => setBrandId(k === ALL_BRANDS || k === null ? null : String(k))}
            items={[{ id: ALL_BRANDS, label: "All brands" }, ...liveBrands.map((b) => ({ id: b.id, label: b.name, leading: brandLeading(b.logo_url) }))]}
          />
        ) : null}
        <p className="text-ink-2 tabular">
          {fees} {fees === 1 ? "fee" : "fees"} · {rows.length - fees} {rows.length - fees === 1 ? "discount" : "discounts"}
          {archivedCount ? (
            <>
              {" · "}
              <Button variant="quiet" className="min-h-0 px-1 py-0 text-body text-ink-2 underline underline-offset-4" onPress={() => setShowArchived((v) => !v)}>
                {showArchived ? "hide" : "show"} {archivedCount} archived
              </Button>
            </>
          ) : null}
        </p>
        </div>
        <div className="flex items-center gap-2">
          {canCreate.ok ? (
            // One primary that stays put: Add fee (a service charge or a deposit usually comes first), not one that moves with the counts.
            <Button size="sm" variant="secondary" onPress={() => setSheet({ mode: "create", kind: "discount" })}>Add discount</Button>
          ) : null}
          {canCreate.ok ? (
            <Button size="sm" variant="primary" onPress={() => setSheet({ mode: "create", kind: "fee" })}>
            Add fee
          </Button>
          ) : null}
        </div>
      </div>

      {/* A Server may read the rules but not run the checks: the panel is left out rather than waiting on a query that never runs (R new 3). */}
      {canValidate ? <ValidationPanel blocking={blocking} advisory={advisory} rows={rows} isPending={validation.isPending} error={validation.error} onOpen={(key) => { const r = rows.find((x) => x.rule_key === key); if (r) setSheet({ mode: "edit", row: r }); }}/> : null}

      {/* Fees and discounts are two lists under their own headings, so no row needs a kind pill. */}
      {rows.length === 0 ? (
        <DataTable
          aria-label="Pricing rules"
          columns={columns}
          rows={rows}
          rowKey={(r) => r.rule_key}
          emptyState={
            // A brand filter can hide every rule: that is not a business with no rules.
            brandId !== null && groupVersions(versions.data).some((r) => showArchived || r.current.status !== "archived") ? (
              <EmptyState variant="centred" title="No rules for this brand" />
            ) : (
              <EmptyState variant="centred" title="No pricing rules" hint="Select Add fee or Add discount. A service charge or a deposit usually comes first." />
            )
          }
        />
      ) : (
        <div className="flex flex-col gap-8">
          {(["fee", "discount"] as const).map((kind) => {
            const lists: RuleList[] = kind === "fee" ? ["fee"] : ["line", "order"];
            const present = lists.filter((l) => rowsOf(l).length > 0);
            if (present.length === 0) return null;
            const title = kind === "fee" ? "Fees" : "Discounts";
            const draggable = canReorder && present.some((l) => rowsOf(l).filter(live).length > 1);
            return (
              <section key={kind} className="flex flex-col gap-3">
                {/* Said once, where the order matters most: discounts taken first can block later ones. */}
                <SectionHeading title={title} aside={kind === "discount" ? (draggable ? "Applied from the top down. Drag to reorder." : "Applied from the top down.") : undefined} />
                {kind === "discount" && present.length > 1 ? (
                  // Discounts on each line are all taken before those on the whole order: two lists, each in its own order.
                  <div className="flex flex-col gap-6">
                    {present.map((l) => (
                      <div key={l} className="flex flex-col gap-1">
                        <Eyebrow>{LEVEL_LABEL[l as "line" | "order"]}</Eyebrow>
                        {table(l, `${title}: ${LEVEL_LABEL[l as "line" | "order"]}`)}
                      </div>
                    ))}
                  </div>
                ) : (
                  table(present[0]!, title)
                )}
                {reorder.error && reorder.variables?.kind === kind ? (
                  reorder.error.code === "version_conflict" ? (
                    <p role="alert" className="text-caption text-status-alert">Someone else changed these rules. The list is up to date; drag again.</p>
                  ) : (
                    <InlineError error={reorder.error} />
                  )
                ) : null}
              </section>
            );
          })}
        </div>
      )}
      <InlineError error={versions.error} className="mt-4" />

      <RuleSheet state={sheet} onClose={() => setSheet(null)} outlets={outlets} brands={brands} categories={categories} groups={groups} allRules={groupVersions(versions.data)} />
    </>
  );
}

function ValidationPanel({ blocking, advisory, rows, isPending, error, onOpen }: { blocking: PricingValidationWarning[]; advisory: PricingValidationWarning[]; rows: RuleRow[]; isPending: boolean; error: Error | null; onOpen: (ruleKey: string) => void }) {
  const [open, setOpen] = useState(true);
  const nameOf = (id: string) => rows.find((r) => r.rule_key === id)?.body.name ?? id;
  if (isPending) return <p className="mb-4 text-caption text-ink-2">Checking the active rule set…</p>;
  if (error) return <InlineError error={error} className="mb-4" />;
  const total = blocking.length + advisory.length;
  // A clean rule set needs no box saying so: the panel appears only with something to fix.
  if (total === 0) return null;
  return (
    <div className="mb-6 rounded-[14px] border border-rule bg-surface">
      <div className="flex flex-wrap items-center gap-3 px-5 py-2.5">
        <span className="text-[13px] font-medium text-ink-2">Checks</span>
        {blocking.length ? (
          <span className="inline-flex items-center gap-1 text-status-alert">
            <Icon icon={AlertTriangle} size={16} /> {blocking.length} blocking
          </span>
        ) : null}
        {advisory.length ? (
          <span className="inline-flex items-center gap-1 text-ink-2">
            <Icon icon={Info} size={16} /> {advisory.length} advisory
          </span>
        ) : null}
        <Button variant="quiet" className="ml-auto" onPress={() => setOpen((v) => !v)}>
          {open ? "Hide" : "Show"}
        </Button>
      </div>
      {open ? (
        <ul className="flex flex-col border-t border-rule-subtle">
          {[...blocking, ...advisory].map((w, i) => (
            // The message takes the row; the rule buttons go under it when the row is narrow, never squeezing it to a word a line (F-N1).
            // The check's code is for machines, so it is not shown (E-N12).
            <li key={`${w.code}-${i}`} className="flex items-start gap-3 border-b border-rule-subtle px-5 py-2.5 last:border-b-0">
              <Icon icon={w.severity === "blocking" ? AlertTriangle : Info} size={16} className={`mt-0.5 shrink-0 ${w.severity === "blocking" ? "text-status-alert" : "text-ink-2"}`} />
              <span className="flex min-w-0 flex-1 flex-wrap items-start justify-between gap-x-3 gap-y-1">
              <span className="min-w-[min(100%,240px)] flex-1">
                <span className="text-ink">{w.message}</span>
                {w.product_ids?.length ? <span className="ml-2 text-caption text-ink-2">{plural(w.product_ids.length, "product")}</span> : null}
              </span>
              <span className="flex flex-wrap gap-1">
                {w.rule_ids.map((id) => (
                  <Button key={id} variant="quiet" className="min-h-11 px-2 text-caption" onPress={() => onOpen(id)}>
                    {nameOf(id)}
                  </Button>
                ))}
              </span>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
