"use client";

import { Button, InlineError, Money, MoneyField, PercentField, Select, Sheet, useLocale, FieldsLocked } from "@sail/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { greyPill, Group, SheetSection } from "@/components/office/parts";
import { Warnings } from "@/components/backoffice/Warnings";
import { idempotencyKey, req, type ApiError } from "@/lib/api";
import { api } from "@/lib/api.browser";
import type { Product } from "@/lib/api/types";
import { useFreshErrors } from "@/lib/fresh-errors";
import { useCan } from "@/lib/can";
import { changedPrice, type PriceChange } from "@sail/shared";

type Mode = "set" | "add" | "percent";

/** The change as the person chose it, or null while its value is not typed yet. */
function toChange(mode: Mode, amount: number | null, bps: number | null): PriceChange | null {
  if (mode === "set") return amount === null ? null : { kind: "set", price: amount };
  if (mode === "add") return amount === null ? null : { kind: "add", amount };
  return bps === null ? null : { kind: "percent", bps };
}

type Prices = { price: number; prices_by_order_type: Partial<Record<string, number>> };
const otherPrices = (p: Prices) => Object.values(p.prices_by_order_type).filter((v): v is number => typeof v === "number");

/** A percentage that takes a price above zero to zero or less: refused here and by the register. */
function makesFree(products: Prices[], change: PriceChange | null, alsoByOrderType: boolean): boolean {
  if (change?.kind !== "percent") return false;
  return products.some((p) => [p.price, ...(alsoByOrderType ? otherPrices(p) : [])].some((v) => v > 0 && changedPrice(v, change) <= 0));
}

/**
 * Select rows, choose one change, one call to /v1/products/bulk-price. The change itself is sent with the prices the
 * preview worked from (the same rule as the register's, @sail/shared). When a stored price differs from one shown
 * (someone changed it since the rows were selected, or an earlier Save went through unanswered), the register refuses
 * the whole edit, and the sheet shows the current prices and their preview for the person to confirm, so a saved
 * change is always the one previewed. Per-order-type prices move with the base price.
 */
export function BulkPriceSheet({ isOpen, products, onClose, onSaved }: { isOpen: boolean; products: Product[]; onClose: () => void; onSaved: () => void }) {
  const { moneyText } = useLocale();
  const qc = useQueryClient();
  const [mode, setMode] = useState<Mode>("set");
  const [amount, setAmount] = useState<number | null>(null);
  const [bps, setBps] = useState<number | null>(null);
  const [alsoByOrderType, setAlsoByOrderType] = useState(true);
  const [warnings, setWarnings] = useState<string[]>([]);
  /** The register's prices, when it refused a save because they had changed since the rows were selected. */
  const [current, setCurrent] = useState<Map<string, Prices> | null>(null);
  /** One key for one opening and one request: the same Save sent again is answered from the first one's result. */
  const sent = useRef<{ body: string; key: string } | null>(null);
  useEffect(() => {
    if (!isOpen) return;
    setCurrent(null);
    sent.current = null;
  }, [isOpen]);

  const shown = useMemo(() => products.map((p) => ({ ...p, ...current?.get(p.id) })), [products, current]);
  const change = useMemo(() => toChange(mode, amount, bps), [mode, amount, bps]);
  const changes = useMemo(() => shown.map((p) => ({ product: p, price: change ? changedPrice(p.price, change) : p.price })), [shown, change]);
  const free = makesFree(shown, change, alsoByOrderType);

  const save = useMutation<{ data: { updated: number }; warnings: string[] }, ApiError>({
    mutationFn: () => {
      const body = {
        product_ids: shown.map((p) => p.id),
        change: change!,
        order_type_prices: alsoByOrderType,
        expected: shown.map((p) => ({ product_id: p.id, price: p.price, prices_by_order_type: p.prices_by_order_type })),
      };
      const text = JSON.stringify(body);
      if (sent.current?.body !== text) sent.current = { body: text, key: idempotencyKey() };
      return req(api.POST("/v1/products/bulk-price", { body, headers: { "Idempotency-Key": sent.current.key } }));
    },
    onError: (e) => {
      if (e.details?.reason !== "prices_changed" || !Array.isArray(e.details.current)) return;
      setCurrent(new Map((e.details.current as ({ product_id: string } & Prices)[]).map((x) => [x.product_id, { price: x.price, prices_by_order_type: x.prices_by_order_type }])));
      void qc.invalidateQueries({ queryKey: ["products"] });
    },
    onSuccess: async (res) => {
      await qc.invalidateQueries({ queryKey: ["products"] });
      if (res.warnings.length) setWarnings(res.warnings);
      else onSaved();
    },
  });

  const ready = change !== null && !free && (change.kind === "set" || (change.kind === "add" ? change.amount !== 0 : change.bps !== 0));
  const stale = save.error?.details?.reason === "prices_changed";

  const mayEdit = useCan("products.bulk_price");
  useFreshErrors(isOpen, { mode, amount, bps, alsoByOrderType }, save);
  return (
    <FieldsLocked locked={!mayEdit.ok}>
    <Sheet
      isOpen={isOpen}
      onOpenChange={(open) => !open && onClose()}
      isDismissable={!save.isPending}
      width="lg"
      title={`Set prices for ${products.length} ${products.length === 1 ? "product" : "products"}`}
      description="One change for every selected product. Nothing is saved until you select the button below."
      footer={
        <>
          <Button variant="secondary" className={greyPill} onPress={onClose} isDisabled={save.isPending}>
            Cancel
          </Button>
          <Button variant="primary" onPress={() => save.mutate()} isPending={save.isPending} isDisabled={!mayEdit.ok || !ready}>
            Save {products.length} {products.length === 1 ? "price" : "prices"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-7">
        <SheetSection title="Change">
        <div className="grid gap-4 sm:grid-cols-[220px_200px]">
          <Select
            label="Change"
            selectedKey={mode}
            onSelectionChange={(k) => k && setMode(k as Mode)}
            items={[
              { id: "set", label: "Set base price to" },
              { id: "add", label: "Add or subtract an amount", description: "Use a minus sign to reduce." },
              { id: "percent", label: "Change by a percentage", description: "Rounded to the nearest cent." },
            ]}
          />
          {mode === "percent" ? (
            <PercentField
              signed
              label="Percentage"
              value={bps}
              onChange={setBps}
              placeholder="10"
              description="Use a minus sign to reduce."
              isInvalid={free}
              errorMessage={free ? "This would make a price zero. To make something free, set its price directly." : undefined}
            />
          ) : (
            <MoneyField label={mode === "set" ? "New base price" : "Amount"} value={amount} onChange={setAmount} placeholder={mode === "set" ? undefined : moneyText(50)} />
          )}
        </div>
        {mode !== "set" ? (
          <Select
            label="Per-order-type prices"
            selectedKey={alsoByOrderType ? "yes" : "no"}
            onSelectionChange={(k) => setAlsoByOrderType(k === "yes")}
            items={[
              { id: "yes", label: "Change them by the same amount" },
              { id: "no", label: "Leave them as they are" },
            ]}
            className="sm:max-w-[320px]"
          />
        ) : null}
        </SheetSection>

        <SheetSection flat title="Preview">
        <Group className="overflow-hidden">
        <table className="w-full text-[14px] leading-5">
          <thead>
            <tr className="text-left text-[12.5px] text-ink-3">
              <th className="border-b border-rule-subtle px-4 py-2 font-medium">Product</th>
              <th className="border-b border-rule-subtle px-4 py-2 text-right font-medium">Before</th>
              <th className="border-b border-rule-subtle px-4 py-2 text-right font-medium">After</th>
              <th className="border-b border-rule-subtle px-4 py-2 text-right font-medium">Δ</th>
            </tr>
          </thead>
          <tbody>
            {changes.map(({ product: p, price }) => (
              <tr key={p.id} className="border-b border-rule-subtle last:border-b-0">
                <td className="px-4 py-2 text-ink break-words">{p.name}</td>
                <td className="px-4 py-2 text-right">
                  <Money cents={p.price} className="text-ink-2" />
                </td>
                <td className="px-4 py-2 text-right">
                  <Money cents={price} className={price !== p.price ? "text-ink font-medium" : "text-ink-2"} />
                </td>
                <td className="px-4 py-2 text-right">{price !== p.price ? <Money cents={price - p.price} signed className="text-ink-2" /> : <span className="text-ink-2">—</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        </Group>
        </SheetSection>

        <Warnings warnings={warnings} />
        {mayEdit.reason ? <p className="text-body text-ink-2">{mayEdit.reason}</p> : null}
        <InlineError error={stale ? { message: "Prices changed since this sheet was opened", remedy: "The preview now shows the current prices. Check it, then save again." } : save.error} />
      </div>
    </Sheet>
    </FieldsLocked>
  );
}
