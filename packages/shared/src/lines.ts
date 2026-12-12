/**
 * A line's choices as one key: each option of each group and how many of it ("2× Ondeh ondeh" is not "1×"), in no
 * order. Two lines with the same key have the same choices, whatever order they were picked in.
 */
export function modifierChoiceKey(ms: readonly { group_id: string; product_id: string; quantity?: number }[]): string {
  return ms
    .map((m) => `${m.group_id}:${m.product_id}×${m.quantity ?? 1}`)
    .sort()
    .join("|");
}
