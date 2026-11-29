/** A chosen modifier as one line of text, its count first when it was chosen more than once: "3× Ondeh ondeh". */
export const modifierLabel = (m: { name: string; quantity: number }): string => (m.quantity > 1 ? `${m.quantity}× ${m.name}` : m.name);
