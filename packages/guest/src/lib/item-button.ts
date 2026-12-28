/**
 * The item sheet's main button. At 390 wide it shows a short label ("Add · €8.50", "Add 2 · €19.00", "Save · €8.50",
 * "Choose an option", "Choose 1 more"). Its accessible name starts with exactly that label, so a voice user can say what they see;
 * the whole sentence ("Add 2 to order", the group a choice is missing from) follows in the name or the description.
 */
export type ItemButtonText = { shown: string; name: string; description: string | null };

export function itemButtonText({ unmet, editing, quantity, price }: { unmet: { message: string; short: string } | null; editing: boolean; quantity: number; price: string | null }): ItemButtonText {
  // "Choose 1 more: Protein" already starts with what the button shows.
  if (unmet) return { shown: unmet.short, name: unmet.message.startsWith(unmet.short) ? unmet.message : unmet.short, description: unmet.message.startsWith(unmet.short) ? null : unmet.message };
  const sentence = editing ? "Save changes" : quantity > 1 ? `Add ${quantity} to order` : "Add to order";
  // Until the register has priced the line the button carries the sentence alone.
  if (!price) return { shown: sentence, name: sentence, description: null };
  const verb = editing ? "Save" : quantity > 1 ? `Add ${quantity}` : "Add";
  const shown = `${verb} · ${price}`;
  return { shown, name: shown, description: sentence };
}
