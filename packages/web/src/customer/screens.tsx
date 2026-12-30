"use client";

import { cx, useLocale } from "@sail/ui";
import { ORDER_TYPE_LABEL } from "@/pos/lib/format";
import type { OrderType } from "@/pos/api/types";
import type { CustomerScreen, ScreenOrder, ScreenSettings } from "./api";
import { BigFigure, Frame, Lines, MenuPages, Newest, ON_PANEL_QUIET, TEXT, useBreakdown } from "./parts";
import { fitSize, itemCount, olderLines, type Followed } from "./view";

const orderType = (o: ScreenOrder) => ORDER_TYPE_LABEL[o.order_type as OrderType] ?? null;
const heading = (o: ScreenOrder) => [itemCount(o.item_count), o.bill_label].filter(Boolean).join(", ");

/** Between customers: the brand, a welcome, and the menu when the display has one. */
export function WaitingScreen({ settings }: { settings: ScreenSettings }) {
  return (
    <Frame
      settings={settings}
      large
      panelContent={
        <div className="mt-auto pb-[calc(12*var(--u))]">
          <h1 className={cx(TEXT.headline, "text-balance")}>Good to see you</h1>
          <p className={cx("mt-[calc(18*var(--u))]", TEXT.row, ON_PANEL_QUIET)}>Your order will show here as we enter it.</p>
        </div>
      }
    >
      {settings.menu.length ? <MenuPages menu={settings.menu} /> : null}
    </Frame>
  );
}

/** The order as it is keyed in: the latest item large at the foot, beside the total. */
export function OrderScreen({ settings, order, followed }: { settings: ScreenSettings; order: ScreenOrder; followed: Followed }) {
  const breakdown = useBreakdown(order);
  // Paid for in part already (a table adding to its bill): what is left is the figure to read.
  const partPaid = order.due > 0 && order.due !== order.total;
  const paidUp = order.due <= 0 && order.total > 0;
  return (
    <Frame
      settings={settings}
      aside={orderType(order)}
      panelContent={
        <>
          <p className={cx(TEXT.row, ON_PANEL_QUIET)}>{heading(order)}</p>
          <BigFigure label={partPaid ? "Left to pay" : paidUp ? "Paid" : "Total"} amount={partPaid ? order.due : order.total} rows={partPaid ? [...breakdown, { name: "Total", amount: order.total }] : breakdown} />
        </>
      }
    >
      <Lines lines={olderLines(followed)} />
      {followed.focus ? <Newest focus={followed.focus} /> : null}
    </Frame>
  );
}

/** Paying: the amount to pay, with the payment image while its method is chosen, or the items again. */
export function PayingScreen({ settings, order, payment }: { settings: ScreenSettings; order: ScreenOrder; payment: CustomerScreen["payment"] }) {
  const breakdown = useBreakdown(order);
  const image = payment && settings.payment_image?.tender_type_id === payment.tender_type_id ? settings.payment_image.image_url : null;
  // Cash is rounded, and a bill may be paid in part: then the total is said too, above what to pay now.
  const total = order.due !== order.total ? [{ name: "Total", amount: order.total }] : [];
  return (
    <Frame
      settings={settings}
      aside={orderType(order)}
      panelContent={
        <>
          <p className={cx("shrink-0", TEXT.row, ON_PANEL_QUIET)}>{heading(order)}</p>
          {image ? (
            <ul className="portrait:hidden mt-[calc(20*var(--u))] flex min-h-0 flex-1 flex-col gap-[calc(12*var(--u))] overflow-hidden text-[calc(24*var(--u))] leading-[1.3] [mask-image:linear-gradient(to_bottom,black_85%,transparent)]">
              {order.lines.map((l) => (
                <li key={l.id} className="flex">
                  <span className="w-[calc(40*var(--u))] shrink-0 font-semibold">{l.quantity}</span>
                  <span className="min-w-0 [overflow-wrap:anywhere]">{l.name}</span>
                </li>
              ))}
            </ul>
          ) : null}
          <BigFigure label="Please pay" amount={order.due} rows={image ? total : [...breakdown, ...total]} />
        </>
      }
    >
      {image ? <ScanToPay image={image} tender={payment!.tender} due={order.due} /> : <Lines lines={order.lines} />}
    </Frame>
  );
}

function ScanToPay({ image, tender, due }: { image: string; tender: string; due: number }) {
  const { money } = useLocale();
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-[calc(28*var(--u))]">
      <img src={image} alt={`${tender} code to scan`} className="size-[calc(460*var(--u))] rounded-[calc(14*var(--u))] border border-rule bg-white object-contain p-[calc(16*var(--u))]" />
      <p className={cx("text-center text-balance", TEXT.label)}>Scan with your banking app, then pay {money(due)}</p>
    </div>
  );
}

/** Paid: the number to collect with, as large as the screen allows. */
export function PaidScreen({ settings, order, paid }: { settings: ScreenSettings; order: ScreenOrder; paid: NonNullable<CustomerScreen["paid"]> }) {
  const only = paid.payments.length === 1 ? paid.payments[0]! : null;
  const collects = order.order_type === "takeaway" || order.order_type === "pickup";
  return (
    <Frame
      settings={settings}
      aside={orderType(order)}
      panelContent={
        <>
          <Tick />
          <h1 className="mt-[calc(24*var(--u))] font-heading text-[calc(48*var(--u))] leading-[1.1] font-semibold tracking-[-0.03em]">Thank you</h1>
          <BigFigure label={only ? `Paid by ${only.tender}` : "Paid"} amount={only ? only.amount : order.total} rows={paid.change > 0 ? [{ name: "Change", amount: paid.change }] : []} />
        </>
      }
    >
      <div className="mt-auto">
        <p className="text-[calc(30*var(--u))] leading-[1.3] text-ink-2">{collects ? "Collect your order with this number" : "Your order number"}</p>
        <p style={{ fontSize: `calc(${fitSize(order.order_no, 700, 184)} * var(--u))` }} className="mt-[calc(10*var(--u))] font-heading leading-none font-semibold tracking-[-0.055em] whitespace-nowrap text-[var(--brand-accent-text,var(--ink))]">
          {order.order_no}
        </p>
      </div>
    </Frame>
  );
}

function Tick() {
  return (
    <svg viewBox="0 0 72 72" fill="none" aria-hidden className="size-[calc(72*var(--u))]">
      <circle cx="36" cy="36" r="36" fill="currentColor" />
      <path d="M22 37.5 32 47.5 51 27" stroke="var(--brand-accent, var(--ink))" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Cut off from the register: no figure stays up that may since have changed, and the customer is sent to the cashier. */
export function OfflineScreen({ settings }: { settings: ScreenSettings | null }) {
  return (
    <Frame
      settings={settings}
      panel="quiet"
      panelContent={
        <div className="mt-auto border-t border-rule-strong pt-[calc(24*var(--u))]">
          <p className={TEXT.label}>Total</p>
          <p className="text-[calc(40*var(--u))] leading-[calc(104*var(--u))] font-medium">Ask the cashier</p>
        </div>
      }
    >
      <div className="mt-auto flex flex-col gap-[calc(18*var(--u))]">
        <h1 className={cx(TEXT.headline, "text-balance")}>Please check your order with the cashier</h1>
        <p className={cx("text-ink-2", TEXT.row)}>This screen is reconnecting. Your order is safe.</p>
      </div>
    </Frame>
  );
}

/** Paired, but the back office has not chosen a POS station for it yet: said to staff, who can fix it. */
export function NoStationScreen({ settings, name }: { settings: ScreenSettings; name: string }) {
  return (
    <Frame settings={settings} panel="quiet" panelContent={<p className={cx("mt-auto", TEXT.row)}>{name}</p>}>
      <div className="mt-auto flex flex-col gap-[calc(18*var(--u))]">
        <h1 className={cx(TEXT.headline, "text-balance")}>Choose the POS station this screen shows</h1>
        <p className={cx("max-w-[calc(640*var(--u))] text-ink-2", TEXT.row)}>In the back office, open Settings › Stations and choose this customer display. The screen follows by itself.</p>
      </div>
    </Frame>
  );
}
