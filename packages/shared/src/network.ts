const OCTET = "(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)";
const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";

/** A dotted IPv4 address: four numbers from 0 to 255, no leading zeros ("192.168.1.50"). */
export const IPV4_ADDRESS = new RegExp(`^${OCTET}(?:\\.${OCTET}){3}$`);

/**
 * A printer's address on the local network: an IPv4 address, or a host name ("kitchen-printer.local") whose last
 * label has a letter in it, so that numbers that only look like an address ("1.2.3", "999.1.1.1") are refused.
 */
export const PRINTER_HOST = new RegExp(`^(?:${OCTET}(?:\\.${OCTET}){3}|(?=.{1,253}$)(?:${LABEL}\\.)*(?=[a-z0-9-]*[a-z])${LABEL})$`, "i");

/** What a printer's address takes, in the words the back office and the register both show when one is refused. */
export const PRINTER_HOST_HINT = "Enter an IPv4 address or a host name, like 192.168.1.50 or kitchen-printer.local";
