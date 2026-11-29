/**
 * A chosen option as screens show it, its count first when it was chosen more than once: "2× Ondeh ondeh". The same
 * form the register prints on tickets and bills, so a line reads alike on the POS, the back office and the guest's phone.
 */
export const modifierLabel = (m: { name: string; quantity?: number | null }): string => ((m.quantity ?? 1) > 1 ? `${m.quantity}× ${m.name}` : m.name);
