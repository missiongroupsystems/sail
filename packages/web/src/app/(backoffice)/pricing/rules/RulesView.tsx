"use client";

import { Badge, Button, DataTable, EmptyState, Icon, InlineError, Money, SectionHeading, type DataTableColumn, useLocale } from "@sail/ui";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Info } from "lucide-react";
import { useMemo, useState } from "react";
import { label, REPORT_CLASS_LABEL, ROLE_LABEL } from "@/components/backoffice/labels";
import { req } from "@/lib/api";
import { api } from "@/lib/api.browser";
import type { Brand, Category, CustomerGroup, Outlet, PricingRuleVersion, PricingValidationWarning } from "@/lib/api/types";
import { formatBps } from "@/lib/format";
import { keys } from "@/lib/query";
import { RuleSheet, type RuleSheetState } from "./RuleSheet";
import { bodyOf, type RuleBody } from "./rule-form";
import { useCan } from "@/lib/can";
import { plural } from "@/components/backoffice/register";

export type RuleRow = { rule_key: string; current: PricingRuleVersion; versions: PricingRuleVersion[]; body: RuleBody };

const STATUS_ORDER: Record<PricingRuleVersion["status"], number> = { active: 0, scheduled: 1, superseded: 2, archived: 3 };

/** One row per rule key: the active version if there is one, else the newest scheduled, else the newest of the rest. */
/** Rules by key, fees first, then by priority and name (in the merchant's locale, so the server render and the browser agree). */
export function groupVersions(versions: PricingRuleVersion[], locale: string): RuleRow[] {
  const byKey = new Map<string, PricingRuleVersion[]>();
  for (const v of versions) byKey.set(v.rule_key, [...(byKey.get(v.rule_key) ?? []), v]);
  return Array.from(byKey.entries())
    .map(([rule_key, list]) => {
      const sorted = list.slice().sort((a, b) => b.version - a.version);
      const current = sorted.slice().sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || b.version - a.version)[0]!;
      return { rule_key, current, versions: sorted, body: bodyOf(current) };
    })
    .sort((a, b) => (a.body.kind === b.body.kind ? a.body.priority - b.body.priority || a.body.name.localeCompare(b.body.name, locale) : a.body.kind === "fee" ? -1 : 1));
}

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
  const canValidate = useCan("pricing_rules.validate").ok;
  const { locale, stamp, businessDay, isoDate } = useLocale();
  const [sheet, setSheet] = useState<RuleSheetState>(null);
  const [showArchived, setShowArchived] = useState(false);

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

  const rows = useMemo(() => groupVersions(versions.data, locale).filter((r) => showArchived || r.current.status !== "archived"), [versions.data, showArchived, locale]);
  const archivedCount = useMemo(() => groupVersions(versions.data, locale).filter((r) => r.current.status === "archived").length, [versions.data, locale]);
  const fees = rows.filter((r) => r.body.kind === "fee").length;

  const columns: DataTableColumn<RuleRow>[] = [
    {
      key: "name",
      header: "Rule",
      isRowHeader: true,
      // The Fees and Discounts tables share one set of column widths, so their columns line up; a long name wraps
      // inside its own column rather than running over the next.
      width: "30%",
      className: "whitespace-normal!",
      // The rows run in priority order, so the priority itself is left to the sheet; a status pill shows only when the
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
          emptyState={<EmptyState variant="centred" title="No pricing rules" hint="Select Add fee or Add discount. A service charge or a deposit usually comes first." />}
        />
      ) : (
        <div className="flex flex-col gap-8">
          {(["fee", "discount"] as const).map((kind) => {
            const list = rows.filter((r) => r.body.kind === kind);
            if (list.length === 0) return null;
            const title = kind === "fee" ? "Fees" : "Discounts";
            return (
              <section key={kind} className="flex flex-col gap-3">
                <SectionHeading title={title} />
                <DataTable
                  aria-label={title}
                  columns={columns}
                  rows={list}
                  rowKey={(r) => r.rule_key}
                  steadyColumns
                  onRowAction={(r) => setSheet({ mode: "edit", row: r })}
                  rowClassName={(r) => (r.current.status === "archived" ? "text-ink-2" : undefined)}
                />
              </section>
            );
          })}
        </div>
      )}
      <InlineError error={versions.error} className="mt-4" />

      <RuleSheet state={sheet} onClose={() => setSheet(null)} outlets={outlets} brands={brands} categories={categories} groups={groups} allRules={groupVersions(versions.data, locale)} />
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
