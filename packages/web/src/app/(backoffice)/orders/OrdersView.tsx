"use client";

import { Check, ChefHat, Circle, CircleX, Inbox, Send, Truck, type LucideIcon } from "lucide-react";
import { Badge, DataTable, FilterTabs, EmptyState, InlineError, Money, Select, TextField, type DataTableColumn, useLocale } from "@sail/ui";
import { countsAsCheck } from "@sail/shared";
import { useQuery } from "@tanstack/react-query";
import { keepWithinOutlet } from "@/lib/outlet-placeholder";
import { useEffect, useMemo, useState } from "react";
import { useBusinessDate } from "@/lib/business-date";
import { label, ORDER_STATUS_LABEL, ORDER_TYPES, ORDER_TYPE_LABEL } from "@/components/backoffice/labels";
import { OutletChoice, useOutletChoice } from "@/components/backoffice/OutletChoice";
import { plural } from "@/components/backoffice/register";
import { req } from "@/lib/api";
import { api } from "@/lib/api.browser";
import type { OrderSnapshot, Outlet } from "@/lib/api/types";
import type { Scope } from "@/lib/cookies";
import { keys } from "@/lib/query";
import { StatTile, StatTiles } from "@/components/backoffice/StatTiles";
import { OrderDrawer } from "./OrderDrawer";
import { balanceParts } from "@/lib/format";
import { useUrlState } from "@/lib/url-state";
import { DateRangeFields } from "../reports/ReportRange";
import { rangeValid as isRangeValid, shownOrders, withStillOpen } from "./orders-range";

const OPEN_STATUSES = new Set(["open", "fired", "ready", "out_for_delivery"]);

const ANY = "__any__";
const DATE = /^\d{4}-\d{2}-\d{2}$/;
type Range = "today" | "all";

export function statusTone(status: string): "neutral" | "seated" | "sent" | "bill" | "paid" | "alert" {
  switch (status) {
    case "open":
      return "seated";
    case "fired":
      return "sent";
    case "ready":
    case "out_for_delivery":
      return "bill";
    case "completed":
      return "paid";
    case "cancelled":
      return "alert";
    default:
      return "neutral";
  }
}

/** An icon for each order status, so a pill is never colour alone. */
export function statusIcon(status: string): LucideIcon | undefined {
  return ({ open: Circle, fired: Send, ready: ChefHat, out_for_delivery: Truck, completed: Check, cancelled: CircleX } as Record<string, LucideIcon>)[status];
}

type StatusTab = "all" | "open" | "completed" | "cancelled";

/** The most orders one list shows; it asks the register for one more, to know whether there are others. */
const LIMIT = 200;

function useDebounced(value: string, ms = 250): string {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export function whoFor(o: OrderSnapshot, tableName: (id: string | null) => string): string {
  if (o.order_type === "dine_in") return tableName(o.table_id);
  const ref = o.customer_ref;
  return ref?.name || ref?.mobile || "—";
}

/** Under an order's total: "Unpaid" until something is paid, then what is still owed. Nothing for a settled or cancelled order. */
export function Owing({ order: o }: { order: Pick<OrderSnapshot, "status" | "paid_total" | "balance"> }) {
  if (o.status === "cancelled" || o.balance === 0) return null;
  const { owed, cents } = balanceParts(o.balance);
  // The outer element keeps the register's signed balance.
  return (
    <span className="whitespace-nowrap text-[12.5px] leading-4 text-ink-2" data-cents={o.balance}>
      {!owed && o.paid_total === 0 ? (
        "Unpaid"
      ) : (
        <>
          <Money cents={cents} size="caption" /> {owed ? "owed to the guest" : "still to pay"}
        </>
      )}
    </span>
  );
}

/** Orders: today and all, per outlet, with a read-only detail drawer. Amounts are the register's. */
export function OrdersView({ outlets, scope, initialOutletId, initial }: { outlets: Outlet[]; scope: Scope; initialOutletId: string | null; initial?: { orderId: string | null; range: Range | null; from: string | null; to: string | null } }) {
  const { clock, dayClock } = useLocale();
  const { outletId, setOutletId, scoped } = useOutletChoice(outlets, scope, initialOutletId);
  const today = useBusinessDate(outletId);
  const [range, setRange] = useState<Range>(initial?.range ?? "today");
  // Status is a tab the register filters by; the chosen tab shows how many rows came back.
  const [statusTab, setStatusTab] = useState<StatusTab>("all");
  const [orderType, setOrderType] = useState<string | null>(null);
  // All orders: a range of business dates; either end may be left empty (a link with the old `?date=` opens as that one day).
  const [from, setFrom] = useState(initial?.from ?? "");
  const [to, setTo] = useState(initial?.to ?? "");
  const rangeValid = isRangeValid(from, to, today);
  const [q, setQ] = useState("");
  const [openId, setOpenId] = useState<string | null>(initial?.orderId ?? null);
  // The open order and the range live in the address, so a refresh keeps them and an order can be linked (A P14). An old
  // `?date=` was read into From and To, so it leaves the address.
  useUrlState({ outlet: scoped ? null : outletId, order: openId, range: range === "all" ? "all" : null, from: range === "all" && DATE.test(from) ? from : null, to: range === "all" && DATE.test(to) ? to : null, date: null });
  const dq = useDebounced(q.trim());

  const filters = useMemo(
    () => ({
      // The tab is a filter the register applies, so it covers every order, not only the 200 returned.
      ...(statusTab === "open" ? { open_only: "true" as const } : statusTab === "all" ? {} : { status: statusTab }),
      order_type: orderType ?? undefined,
      // All orders always asks for a range, so the register lists the newest first and the cap drops the oldest: an empty
      // To is today, as no order has a later business date.
      ...(range === "today" ? { business_date: today ?? undefined } : { business_date_from: from || undefined, business_date_to: to || (today ?? undefined) }),
      q: dq || undefined,
    }),
    [statusTab, orderType, range, from, to, dq, today],
  );

  const orders = useQuery({
    queryKey: keys.orders(outletId ?? "", filters),
    queryFn: async () => {
      const list = (extra: { open_only?: "true"; business_date?: undefined }) =>
        req(api.GET("/v1/outlets/{id}/orders", { params: { path: { id: outletId! }, query: { ...filters, order_type: filters.order_type as (typeof ORDER_TYPES)[number] | undefined, limit: LIMIT + 1, ...extra } } })).then((r) => r.data as unknown as OrderSnapshot[]);
      // Today also lists the orders still open from an earlier day, as the till does; nothing completed or cancelled is one.
      if (range !== "today" || statusTab === "completed" || statusTab === "cancelled") return list({});
      const [day, open] = await Promise.all([list({}), list({ open_only: "true", business_date: undefined })]);
      return withStillOpen(day, open, today!);
    },
    enabled: outletId !== null && (range === "today" ? today !== null : rangeValid && (to !== "" || today !== null)),
    placeholderData: keepWithinOutlet(outletId),
    refetchInterval: range === "today" ? 15_000 : false,
  });
  const tables = useQuery({
    queryKey: keys.tables(outletId ?? ""),
    queryFn: () => req(api.GET("/v1/tables", { params: { query: { outlet_id: outletId!, include_archived: "true" } } })).then((r) => r.data),
    enabled: outletId !== null,
    staleTime: 60_000,
  });
  const itemCount = (o: OrderSnapshot) => o.lines.filter((l) => l.status !== "voided").reduce((n, l) => n + l.quantity, 0);
  const tableName = (id: string | null) => (id ? tables.data?.find((t) => t.id === id)?.name ?? "Table" : "—");

  const columns: DataTableColumn<OrderSnapshot>[] = [
    { key: "order_no", header: "Order", isRowHeader: true, render: (o) => <span className="font-medium text-ink">{o.order_no}</span> },
    { key: "opened_at", header: "Opened", sortable: true, render: (o) => <span className="tabular whitespace-nowrap" title={dayClock(o.opened_at)}>{range === "today" && o.business_date === today ? clock(o.opened_at) : dayClock(o.opened_at)}</span> },
    // Below 1280px Type and Items step aside so the row fits without a sideways scroll (F-N2).
    { key: "order_type", header: "Type", sortable: true, hideBelow: "xl", render: (o) => label(ORDER_TYPE_LABEL, o.order_type) },
    { key: "status", header: "Status", sortable: true, render: (o) => <Badge tone={statusTone(o.status)} icon={statusIcon(o.status)}>{label(ORDER_STATUS_LABEL, o.status)}</Badge> },
    {
      key: "who",
      header: "Table or guest",
      render: (o) => (
        // One line, so a row is 44px: the covers follow the table in grey. Below 1280px, where Items steps aside, an order
        // with no items says so here, so a row the Completed tile leaves out shows why.
        <span className="whitespace-nowrap">
          <span className="text-ink">{whoFor(o, tableName)}</span>
          {o.pax ? <span className="text-ink-2"> · {plural(o.pax, "guest")}</span> : null}
          {itemCount(o) === 0 ? <span className="text-ink-2 xl:hidden"> · 0 items</span> : null}
        </span>
      ),
    },
    { key: "lines", header: "Items", numeric: true, hideBelow: "xl", render: itemCount },
    {
      key: "total",
      header: "Total",
      numeric: true,
      sortable: true,
      sortValue: (o) => o.totals.total,
      render: (o) => (
        <span className="flex flex-col items-end leading-5">
          <Money cents={o.totals.total} />
          <Owing order={o} />
        </span>
      ),
    },
  ];

  // One more than is shown, so the cap line says so only when there is an older order.
  const list = shownOrders(orders.data, range === "today" || rangeValid, LIMIT);
  const shown = list?.rows ?? [];
  // Counts of the rows on screen; no amount is worked out here. Open is every open order, one with no items or
  // from an earlier day too, as Today's "Open now" counts it: each holds back its day's close. Completed and Guests count
  // checks (`countsAsCheck`, the rule the reports count by), so an empty or cancelled order is listed but not counted
  // there; on Today they are the day's own.
  const openCount = shown.filter((o) => OPEN_STATUSES.has(o.status)).length;
  const checks = shown.filter((o) => countsAsCheck(o) && (range === "all" || o.business_date === today));
  const completedCount = checks.filter((o) => o.status === "completed").length;
  const covers = checks.reduce((n, o) => n + (o.pax ?? 0), 0);

  return (
    <>
      {outlets.length > 0 ? (
        <StatTiles className="mb-6">
          <StatTile label="Open" value={list ? openCount : "—"} />
          <StatTile label="Completed" value={list ? completedCount : "—"} />
          <StatTile label="Guests" value={list ? covers : "—"} />
        </StatTiles>
      ) : null}
      {/* Top-aligned, so a message under To leaves the row's fields in line. */}
      <div className="mb-3 flex flex-wrap items-start gap-3">
        <OutletChoice outlets={outlets} scope={scope} outletId={outletId} onChange={setOutletId} />
        <FilterTabs<Range>
          aria-label="Range"
          selectedId={range}
          onSelect={setRange}
          options={[
            { id: "today", label: "Today" },
            { id: "all", label: "All orders" },
          ]}
        />
        {range === "all" ? (
          <>
            <DateRangeFields from={from} to={to} setFrom={setFrom} setTo={setTo} isInvalid={!rangeValid} />
            {/* The dates and the filters are a row each, rather than wrapping wherever the width runs out. */}
            <div className="basis-full" aria-hidden />
          </>
        ) : null}
        <FilterTabs<StatusTab>
          aria-label="Status"
          className="self-center"
          selectedId={statusTab}
          onSelect={setStatusTab}
          options={(["all", "open", "completed", "cancelled"] as const).map((id) => ({ id, label: id === "all" ? "All" : id === "open" ? "Open" : id === "completed" ? "Completed" : "Cancelled", count: id === statusTab && list ? shown.length : undefined }))}
        />
        <Select aria-label="Order type" variant="toolbar" size="sm" selectedKey={orderType ?? ANY} onSelectionChange={(k) => setOrderType(k === ANY ? null : k)} items={[{ id: ANY, label: "Any type" }, ...ORDER_TYPES.map((t) => ({ id: t, label: ORDER_TYPE_LABEL[t]! }))]} />
        <TextField size="sm" aria-label="Search orders" type="search" value={q} onChange={setQ} placeholder="Order number or customer" className="w-[240px]" />
      </div>

      {outlets.length === 0 ? (
        <EmptyState title="No outlets yet" hint="Orders belong to an outlet. Add an outlet first." />
      ) : (
        <DataTable
          aria-label="Orders"
          columns={columns}
          rows={shown}
          rowKey={(o) => o.id}
          // A backwards range asks the register nothing, so it is not loading: the table says nothing matches.
          isLoading={orders.isPending && (range === "today" || rangeValid)}
          className={orders.isPlaceholderData ? "opacity-60" : undefined}
          onRowAction={(o) => setOpenId(o.id)}
          emptyState={<EmptyState variant="centred" icon={Inbox} title={range === "today" ? "No orders today" : "No orders match"} hint={range === "today" ? "Orders appear here as stations open them." : "Try other dates or clear the filters."} />}
        />
      )}
      <InlineError error={orders.error} className="mt-4" />
      {/* The count is on the status tab; the cap is said only when there are more. */}
      {list?.more ? <p className="mt-4 text-caption text-ink-2 tabular">{range === "all" ? `Showing the newest ${LIMIT}. Narrow the dates to see older orders.` : `Showing the first ${LIMIT}. Filter by status or type to see the rest.`}</p> : null}

      <OrderDrawer orderId={openId} outletId={outletId} tableName={tableName} onClose={() => setOpenId(null)} />
    </>
  );
}
