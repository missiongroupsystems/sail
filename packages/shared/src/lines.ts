import { sameAllergens } from "./allergens.js";

/**
 * A line's choices as one key: each option of each group and how many of it ("2× Ondeh ondeh" is not "1×"), in no
 * order. Two lines with the same key have the same choices, whatever order they were picked in. With `prices`, each
 * option's price is part of the key too: the same choices at another price are not the same item.
 */
export function modifierChoiceKey(ms: readonly { group_id: string; product_id: string; quantity?: number; price?: number }[], opts: { prices?: boolean } = {}): string {
  return ms
    .map((m) => `${m.group_id}:${m.product_id}×${m.quantity ?? 1}${opts.prices ? `@${m.price ?? 0}` : ""}`)
    .sort()
    .join("|");
}

/** A line as a merge sees it. `unit_price` left out (a till does not know the register's price) is not compared. */
export type MergeLine = {
  id?: string;
  product_id: string;
  status: string;
  seat_no?: number | null;
  course_no?: number | null;
  notes?: string | null;
  open_price?: number | null;
  /** The staff id of who added it. */
  added_by_id?: string | null;
  round_id?: string | null;
  unit_price?: number;
  modifiers?: readonly { group_id: string; product_id: string; quantity?: number; price?: number }[] | null;
  /** The guest's allergies flagged on the line (allergen codes). */
  allergy_flags?: readonly string[] | null;
};

/** The order as a merge sees it: pricing frozen (a payment), how many bills, and the lines a discount or comp on chosen lines names. */
export type MergeOrder = { frozen: boolean; bills: number; named: ReadonlySet<string> };

/**
 * Whether `add` (`lines.add` with `merge`) may raise `into` instead of being a line of its own. When in doubt, a new
 * line: the same product, pending or held as `into` is, same seat, course, notes and choices at the same prices (and
 * the same price, when both are known) and the same allergy flags, added by the same staff member; never an open price, a guest's QR item, an
 * order with a payment or split into more than one bill, or a line named by a discount or comp on chosen lines.
 */
export function canMergeInto(into: MergeLine, add: MergeLine, order: MergeOrder): boolean {
  if (order.frozen || order.bills > 1 || (into.id != null && order.named.has(into.id))) return false;
  if (into.open_price != null || add.open_price != null || into.round_id != null || add.round_id != null) return false;
  if (!into.added_by_id || into.added_by_id !== add.added_by_id) return false;
  if (into.status !== add.status || (into.status !== "pending" && into.status !== "held")) return false;
  if (into.unit_price !== undefined && add.unit_price !== undefined && into.unit_price !== add.unit_price) return false;
  return (
    into.product_id === add.product_id &&
    (into.seat_no ?? null) === (add.seat_no ?? null) &&
    (into.course_no ?? null) === (add.course_no ?? null) &&
    (into.notes?.trim() || null) === (add.notes?.trim() || null) &&
    sameAllergens(into.allergy_flags, add.allergy_flags) &&
    modifierChoiceKey(into.modifiers ?? [], { prices: true }) === modifierChoiceKey(add.modifiers ?? [], { prices: true })
  );
}
