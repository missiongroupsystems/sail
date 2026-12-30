/**
 * The words of a station's Pairing section. They name no device: a POS station may run on any tablet and a kitchen
 * or customer display on any screen. A station holds one device at a time, so pairing a new one signs the current one out, and the
 * section says so before a code is asked for.
 */
export const PAIR_BUTTON = "Pair a device";

/** Where each kind of station is opened on its device. */
const ADDRESS: Record<string, string> = { pos: "/pos", display: "/kds", customer: "/customer" };

export function pairingCopy(station: { paired: boolean; kind: string; device_label?: string | null }) {
  const current = station.device_label ? `${station.device_label}` : "the device paired now";
  return {
    button: PAIR_BUTTON,
    /** Only for a paired station: what pairing does to the device it has. */
    replaces: station.paired ? `Pairing a new device signs out ${current}.` : null,
    address: ADDRESS[station.kind] ?? "/pos",
  };
}
