"use client";

import { AllergyPills, BrandButton, GuestStepper, Icon, InlineError, Money, modifierLabel } from "@sail/ui";
import { Pencil, ShoppingBag, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Input, Label, TextField as AriaTextField } from "react-aria-components";
import type { BasketItem } from "@/lib/basket";
import { plainError, waitWords } from "@/lib/plain-error";
import { offendingKey, type SendError } from "@/lib/send-errors";
import type { CompiledMenu, GuestSession, GuestTax } from "@/lib/types";
import { priceNote } from "./priceNote";
import type { Quote } from "./useQuote";
import { Dock, PageHeader } from "./Shell";

export type { SendError };

export type ReviewViewProps = {
  session: GuestSession;
  menu: CompiledMenu;
  items: BasketItem[];
  guestName: string;
  onGuestName: (name: string) => void;
  canOrder: boolean;
  sending: boolean;
  error: SendError | null;
  onEdit: (key: string) => void;
  onRemove: (key: string) => void;
  /** A new quantity for a line (1 or more; Remove takes it off). */
  onQuantity: (key: string, quantity: number) => void;
  onSend: () => void;
  onBack: () => void;
  onClearError: () => void;
  /** How the merchant taxes its prices, from the first scan. */
  tax?: GuestTax | null;
  /** The register's price for these items: each line's amount and the total. */
  quote?: Quote;
};

/**
 * The review page: the items with their choices, a quantity stepper, Edit and Remove on each, an optional name so
 * staff know whose order it is, then "Send to kitchen" with one line over it: the guest pays after the meal, and how
 * the prices are taxed.
 */
/** The most of one item a guest may send: the day's cap where there is one, otherwise 50 (as on the item sheet). */
function maxQuantity(menu: CompiledMenu, productId: string): number {
  const cap = menu.products[productId]?.cap_remaining;
  return cap != null ? Math.max(1, Math.min(50, cap)) : 50;
}

const sendAgainIn = (n: number) => `You can send again in ${waitWords(n)}.`;

export function ReviewView({ session, menu, items, guestName, onGuestName, canOrder, sending, error, onEdit, onRemove, onQuantity, onSend, onBack, onClearError, tax, quote }: ReviewViewProps) {
  // How many things go to the kitchen, as on the cart bar (a count, not a figure the register prices).
  const count = items.reduce((n, item) => n + item.quantity, 0);
  const badKey = offendingKey(error, items, menu);
  const [retryIn, setRetryIn] = useState<number>(0);
  const clearError = useRef(onClearError);
  clearError.current = onClearError;

  // "Sent too recently, try again in N s": count down, then let them try.
  useEffect(() => {
    if (error?.kind !== "rate_limited") {
      setRetryIn(0);
      return;
    }
    setRetryIn(error.retryIn);
    const t = setInterval(() => {
      setRetryIn((n) => {
        if (n <= 1) {
          clearInterval(t);
          clearError.current();
          return 0;
        }
        return n - 1;
      });
    }, 1000);
    return () => clearInterval(t);
  }, [error]);

  // The menu already says these are gone: flag them here and keep Send off until they are removed (D-N3).
  const goneKeys = new Set(items.filter((i) => { const p = menu.products[i.product_id]; return !p || p.sold_out || !p.available_now; }).map((i) => i.key));
  const generalError = error && !badKey && error.kind !== "table_not_open" && error.kind !== "rate_limited" ? plainError(error.error, "send") : null;
  // Why Send is off, in the dock over it; the button keeps its own label.
  const sendOff = !canOrder ? "Ordering isn't open at this table yet. Please ask a member of staff." : goneKeys.size ? `Remove the unavailable ${goneKeys.size === 1 ? "item" : "items"} to send.` : null;

  const [dockHeight, setDockHeight] = useState(0);
  // At least the page's usual 160px, more when the dock is taller, with a 24px gap above it.
  const dockClear = items.length && dockHeight ? Math.max(160, Math.ceil(dockHeight) + 24) : 0;

  return (
    <>
      <PageHeader title="Review order" subtitle={`Table ${session.table.name}`} onBack={onBack} backLabel="Back to the menu" />

      {/* The page ends clear of the dock however tall it grows: offline, waiting to send again, the caption wrapped. */}
      <main className={`flex w-full flex-col gap-7 px-4 pt-2 ${items.length ? "pb-40" : "pb-8"}`} style={dockClear ? { paddingBottom: dockClear } : undefined}>
        {generalError ? <InlineError error={generalError} className="mt-2" /> : null}

        {items.length === 0 ? (
          <div className="flex flex-col items-center gap-4 px-4 py-24 text-center">
            <span className="flex size-14 items-center justify-center rounded-full bg-surface-2 text-ink">
              <Icon icon={ShoppingBag} size={24} />
            </span>
            <p className="max-w-[32ch] text-[15.5px] leading-relaxed text-ink-2">Nothing here yet. Add something from the menu.</p>
            <BrandButton variant="accent" onPress={onBack} className="px-6">
              Back to the menu
            </BrandButton>
          </div>
        ) : (
          <ul className="flex flex-col divide-y divide-rule-subtle" aria-label="Your items">
            {items.map((item) => {
              const itemError = badKey === item.key && error ? error.error : null;
              const said = itemError ? plainError(itemError, "send") : null;
              return (
                <li key={item.key} className="flex flex-col gap-1.5 py-2.5">
                  <div className="flex items-start justify-between gap-4">
                    {/* Plain words: Edit below changes the choices or the note. */}
                    <div className="min-w-0 flex-1">
                      <p className="font-display text-[16px] leading-snug font-medium text-ink wrap-anywhere">{item.name}</p>
                      <AllergyPills codes={item.allergy_flags} className="my-1" />
                      {item.modifiers.length ? (
                        // One run of text, so a dish with several choices stays short.
                        <ul className="text-[14px] leading-snug text-ink-2 wrap-anywhere" aria-label="Choices">
                          {item.modifiers.map((m, i) => (
                            <li key={`${m.group_id}:${m.product_id}`} className="inline">
                              {modifierLabel(m)}
                              {m.price ? (
                                <>
                                  {" "}
                                  <Money cents={m.price} signed size="caption" className="text-[14px] text-ink-2" />
                                </>
                              ) : null}
                              {i < item.modifiers.length - 1 ? ", " : null}
                            </li>
                          ))}
                        </ul>
                      ) : null}
                      {/* A pasted link or a long unbroken run wraps instead of widening the page past the send button. */}
                      {item.notes ? <p className="mt-0.5 text-[14px] leading-snug text-ink-2 italic wrap-anywhere">Note: {item.notes}</p> : null}
                    </div>
                    {/* The line's amount as the register prices it; until it answers, the menu price each. */}
                    <p className="flex shrink-0 flex-col items-end text-right text-[14px] whitespace-nowrap text-ink-2">
                      {quote?.amountOf(item.key) != null ? <Money cents={quote.amountOf(item.key)!} pending={quote.updating} className="text-[15.5px] font-medium text-ink" /> : null}
                      {quote?.amountOf(item.key) == null ? (
                        <span>
                          <Money cents={item.unit_price} className="text-[14px] text-ink-2" /> each
                        </span>
                      ) : null}
                    </p>
                  </div>
                  {goneKeys.has(item.key) ? (
                    <InlineError error={{ message: menu.products[item.product_id]?.sold_out || !menu.products[item.product_id] ? "No longer available." : "Not available right now.", remedy: "Remove it to send the rest." }} />
                  ) : null}
                  {said ? <InlineError error={{ message: said.message, remedy: itemError?.remedy ?? (error?.kind === "group" ? "Tap Edit to choose." : said.remedy) }} /> : null}
                  {/* Wraps rather than widening the page: stepper, Edit and Remove fit one row at 360 px, and never push past it. */}
                  <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                    {/* An unavailable line (sold out, closed or off the menu) cannot grow: its + is off and it has no Edit; Remove takes it off so the rest can be sent. */}
                    <GuestStepper compact value={item.quantity} onChange={(q) => (sending ? undefined : onQuantity(item.key, q))} min={1} max={goneKeys.has(item.key) ? item.quantity : maxQuantity(menu, item.product_id)} label={`Quantity of ${item.name}`} />
                    <span className="-mr-2 ml-auto flex items-center">
                      {/* The way to change the choices or the note, 44px tall (D-N2). */}
                      {!goneKeys.has(item.key) ? (
                        <BrandButton variant="quiet" onPress={() => onEdit(item.key)} isDisabled={sending} aria-label={`Edit ${item.name}`} className="min-h-11! gap-1.5 px-2! text-[14.5px] text-ink-2">
                          <Icon icon={Pencil} size={18} />
                          Edit
                        </BrandButton>
                      ) : null}
                      <BrandButton variant="quiet" onPress={() => onRemove(item.key)} isDisabled={sending} aria-label={`Remove ${item.name}`} className="min-h-11! gap-1.5 px-2! text-[14.5px] text-ink-2">
                        <Icon icon={Trash2} size={18} />
                        Remove
                      </BrandButton>
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        {items.length > 0 && quote?.quote ? (
          <div className="-mt-3 flex items-baseline justify-between gap-4 border-t border-rule pt-4">
            {/* The items as the register prices them; service charge, discounts and any tax added come on the table's bill. */}
            <p className="font-display text-[18px] font-semibold text-ink">Subtotal</p>
            <Money cents={quote.quote.total} size="heading" pending={quote.updating} className="font-display text-[18px] font-semibold text-ink" />
          </div>
        ) : null}

        {items.length > 0 ? (
          <>
            <BrandButton variant="secondary" block onPress={onBack} isDisabled={sending} className="-mt-3">
              Add more items
            </BrandButton>
            <AriaTextField value={guestName} onChange={onGuestName} maxLength={40} autoComplete="given-name" isDisabled={sending} className="flex flex-col gap-3">
              <Label className="font-display text-[16px] font-semibold tracking-tight text-ink">Name for staff (optional)</Label>
              <Input style={dockClear ? { scrollMarginBottom: dockClear } : undefined} className="h-12 w-full scroll-mb-40 rounded-sheet border border-transparent bg-surface-2 px-4 text-[16px] text-ink outline-none placeholder:text-ink-3 focus:border-rule-strong focus:bg-surface disabled:text-ink-disabled" />
            </AriaTextField>
          </>
        ) : null}
      </main>

      {items.length > 0 ? (
        <Dock keeps onHeight={setDockHeight}>
          <div className="flex flex-col gap-2">
            {/* One line over Send. While Send is off it says why; otherwise that the guest pays after the meal, and how the
                prices are taxed. One round every few seconds from a phone: the wait is said too, so it does not read as a
                failed send (T10). The reason is said once, politely, in a live region that is always here; the number on
                screen counts down unannounced. */}
            <p role="status" className={sendOff ? "text-center text-caption text-balance text-ink-2" : "sr-only"}>
              {sendOff ?? (error?.kind === "rate_limited" ? sendAgainIn(error.retryIn) : "")}
            </p>
            {sendOff ? null : retryIn > 0 ? (
              <p aria-hidden className="text-center text-caption text-ink-2">
                {sendAgainIn(retryIn)}
              </p>
            ) : (
              <p className="text-center text-caption text-balance text-ink-2">You pay after your meal. {priceNote(tax)}</p>
            )}
            <BrandButton variant="accent" block className="min-h-14 text-[16.5px]" onPress={onSend} isPending={sending} isDisabled={sendOff !== null || retryIn > 0}>
              {`Send ${count} ${count === 1 ? "item" : "items"} to the kitchen`}
            </BrandButton>
          </div>
        </Dock>
      ) : null}
    </>
  );
}
