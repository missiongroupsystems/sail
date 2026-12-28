"use client";

import { ALLERGEN_OPTIONS, BottomSheet, BrandButton, ChoiceGroup, containsText, TogglePills, cx, GuestStepper, Money, type ChoiceValue, useLocale, usePhotoLoad } from "@sail/ui";
import { useId, useMemo, useState } from "react";
import { photoSrc, uuid, type GuestApi } from "@/lib/api";
import { Label, TextArea, TextField as AriaTextField } from "react-aria-components";
import type { BasketItem } from "@/lib/basket";
import { itemButtonText } from "@/lib/item-button";
import { childGroup, defaultSelection, ruleText, selectionFromModifiers, setGroupValue, toModifiers, topGroups, unitsIn, unmetRequirement, type Selection } from "@/lib/modifiers";
import type { AllergenCode, CompiledGroup, CompiledMenu, CompiledProduct } from "@/lib/types";
import { roundLines, useQuote } from "./useQuote";

export type ItemSheetProps = {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  menu: CompiledMenu;
  product: CompiledProduct;
  /** The basket item being changed, or null when adding. */
  editing: BasketItem | null;
  /** The register's message for a group on this item, from a failed send. */
  groupError?: string | null;
  onAdd: (item: Omit<BasketItem, "key">) => void;
  onUpdate: (key: string, item: Omit<BasketItem, "key">) => void;
  /** For the register's price of the line as chosen. */
  api: GuestApi;
  sessionId: string;
};

const MAX_QTY = 50;

/**
 * The item sheet: required choices first, the same rules as the
 * POS modifier picker, nested choices inline under the option that opens them,
 * a note for the kitchen, and a footer with the quantity stepper and one
 * "Add to order" button that carries the menu price and stays disabled, with the reason, until every
 * minimum is met.
 */
export function ItemSheet({ isOpen, onOpenChange, menu, product, editing, groupError, onAdd, onUpdate, api, sessionId }: ItemSheetProps) {
  const { money } = useLocale();
  // The parent keys this component per opening, so the initial state is the whole reset; a menu refetch while
  // the sheet is open leaves the guest's choices alone.
  const [selection, setSelection] = useState<Selection>(() => (editing ? selectionFromModifiers(editing.modifiers) : defaultSelection(menu, product)));
  const [quantity, setQuantity] = useState(editing?.quantity ?? 1);
  const [notes, setNotes] = useState(editing?.notes ?? "");
  const [allergies, setAllergies] = useState<AllergenCode[]>(editing?.allergy_flags ?? []);
  const [showErrorFor, setShowErrorFor] = useState<string | null>(null);

  const groups = topGroups(menu, product);
  const unmet = unmetRequirement(menu, product, selection);
  const maxQty = product.cap_remaining != null ? Math.max(1, Math.min(MAX_QTY, product.cap_remaining)) : MAX_QTY;

  const setGroup = (g: CompiledGroup, value: ChoiceValue) => {
    setSelection((s) => setGroupValue(menu, s, g, value));
    setShowErrorFor(null);
  };

  const renderGroup = (g: CompiledGroup, parentLabel?: string) => {
    const value = selection[g.id] ?? [];
    const met = unitsIn(value) >= g.min_select;
    const isTarget = (groupError && !showErrorFor && !met) || showErrorFor === g.id;
    // The id lets the Add button scroll to and focus an unmet group, nested ones included.
    return (
      <div key={g.id} id={`group-${g.id}`}>
        <ChoiceGroup
          name={g.name}
          rule={ruleText(g)}
          required={g.min_select > 0}
          met={met}
          mode={g.max_select === 1 && g.min_select >= 1 ? "single" : "multi"}
          maxSelect={g.max_select}
          maxPerOption={g.max_per_modifier}
          options={g.options.map((o) => ({ id: o.product_id, name: o.name, price: o.price }))}
          value={value}
          onChange={(v) => setGroup(g, v)}
          parentLabel={parentLabel}
          errorMessage={isTarget ? (showErrorFor === g.id ? unmet?.message : groupError) : null}
          renderUnder={(optionId) => {
            const child = childGroup(menu, g, optionId);
            if (!child) return null;
            const optionName = g.options.find((o) => o.product_id === optionId)?.name ?? "";
            return renderGroup(child, optionName);
          }}
        />
      </div>
    );
  };

  const commit = () => {
    if (unmet) {
      setShowErrorFor(unmet.group.id);
      const el = document.getElementById(`group-${unmet.group.id}`);
      el?.scrollIntoView({ behavior: "smooth", block: "center" });
      el?.querySelector<HTMLElement>("[role=radio], [role=checkbox], input, [tabindex]")?.focus({ preventScroll: true });
      return;
    }
    const item: Omit<BasketItem, "key"> = {
      product_id: product.id,
      name: product.name,
      unit_price: product.price,
      quantity,
      modifiers: toModifiers(menu, product, selection),
      notes: notes.trim() ? notes.trim().slice(0, 200) : null,
      allergy_flags: allergies,
    };
    if (editing) onUpdate(editing.key, item);
    else onAdd(item);
  };

  // The line as chosen, priced by the register (final review C-6): the button carries the line's total.
  const [lineId] = useState(() => editing?.key ?? uuid());
  const chosen = toModifiers(menu, product, selection);
  const draft = useMemo(() => roundLines([{ key: lineId, product_id: product.id, quantity, modifiers: chosen, notes: null }]), [lineId, product.id, quantity, JSON.stringify(chosen)]); // eslint-disable-line react-hooks/exhaustive-deps
  const quote = useQuote(api, sessionId, draft, isOpen && !unmet);
  const lineTotal = quote.quote?.total ?? null;

  // The same rule as the POS picker: while a minimum is unmet the button says what is missing ("Choose 1 more: Protein").
  // It stays pressable so a VoiceOver user can reach it; pressing takes them to that group.
  // The price is the register's total for the line as chosen (quantity and every option); the phone adds nothing.
  // Until the register has answered, the button carries the sentence alone. While the register prices a change, the old
  // amount is not shown at all: a greyed €8.50 for a line that is now €19.00 read as the price (final2 C Low).
  const priceLine = lineTotal != null && !quote.updating ? money(lineTotal) : null;
  // On the button itself "Add · €19.00", "Add 2 · €19.00", "Save · €19.00", "Choose an option": the sentence wrapped onto two
  // lines at 390 wide (review 4 U7, T10 B4). The accessible name starts with exactly that; the sentence is its description.
  const button = itemButtonText({ unmet, editing: Boolean(editing), quantity, price: priceLine });
  const buttonDescription = useId();
  const contains = containsText(product.allergens);
  // A photo that does not load, tried twice (replaced since this menu was read), leaves the sheet as a dish without one.
  const load = usePhotoLoad(product.image?.url);
  const image = product.image && !load.failed ? product.image : null;

  return (
    <BottomSheet
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      title={product.name}
      media={
        image ? (
          // Its own shape, held before it loads, and never taller than a third of the screen.
          <img key={load.key} src={photoSrc(image.url)} alt="" width={image.width} height={image.height} decoding="async" onError={load.onError} className="block max-h-[34dvh] w-full bg-surface-2 object-cover" style={{ aspectRatio: `${image.width} / ${image.height}` }} />
        ) : undefined
      }
      description={
        product.description || contains ? (
          <>
            {product.description ? <span className="wrap-anywhere">{product.description}</span> : null}
            {contains ? <p className={product.description ? "mt-1" : undefined}>{contains}</p> : null}
          </>
        ) : undefined
      }
      className={groups.length ? "h-[92dvh]" : undefined}
      footer={
        <div className="flex items-center gap-3">
          <GuestStepper value={quantity} onChange={setQuantity} min={1} max={maxQty} label="Quantity" />
          {/* The accessible name starts with the visible label; the sentence follows. While a choice is missing the button looks disabled but stays pressable,
              so a VoiceOver user can reach it; pressing takes them to the group. */}
          <BrandButton variant={unmet ? "secondary" : "accent"} onPress={commit} aria-label={button.name} aria-describedby={button.description ? buttonDescription : undefined} className={cx("min-h-14 min-w-0 flex-1 px-4 py-1.5 text-[16px] leading-tight", unmet && "text-ink-3")}>
            {/* Each part keeps to one line; a wrap only ever falls between the verb and the price, the dot staying with the verb. */}
            {unmet ? (
              // The rule alone ("Choose an option"): the group's name did not fit at 390 wide (T10 B4); pressing goes to the group.
              <span className="max-w-full truncate whitespace-nowrap">{button.shown}</span>
            ) : (
              <span className="flex max-w-full flex-wrap items-baseline justify-center gap-x-1.5 text-center">
                <span className="whitespace-nowrap">{priceLine ? button.shown.slice(0, -priceLine.length - 1) : button.shown}</span>
                {priceLine ? " " : null}
                {priceLine ? <span className="whitespace-nowrap tabular">{priceLine}</span> : null}
              </span>
            )}
          </BrandButton>
          {button.description ? (
            <span id={buttonDescription} hidden>
              {button.description}
            </span>
          ) : null}
        </div>
      }
    >
      <div className="flex flex-col gap-6">
        <Money cents={product.price} size="heading" className="font-heading text-[18px] font-semibold text-ink" />
        {groups.map((g) => renderGroup(g))}
        <TogglePills label="Tell the kitchen about an allergy" labelClassName="font-display text-[16px] font-semibold text-ink" options={ALLERGEN_OPTIONS} value={allergies} onChange={setAllergies} />
        <AriaTextField value={notes} onChange={setNotes} maxLength={200} className="flex flex-col gap-2">
          <Label className="flex items-baseline justify-between gap-3">
            <span className="font-display text-[16px] font-semibold text-ink">Note for the kitchen</span>
          </Label>
          {/* Several lines, so a long note is read whole before it goes (final review C Low). */}
          <TextArea rows={3} placeholder="Less spicy, no ice…" className="min-h-12 w-full resize-none rounded-sheet border border-transparent bg-surface-2 px-4 py-3 text-[16px] leading-snug text-ink outline-none placeholder:text-ink-3 focus:border-rule-strong focus:bg-surface" />
        </AriaTextField>
        {product.cap_remaining != null && product.cap_remaining <= 5 ? <p className="text-caption text-ink-3">Only {product.cap_remaining} left today.</p> : null}
      </div>
    </BottomSheet>
  );
}
