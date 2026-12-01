import { describe, expect, it } from "vitest";
import { IPV4_ADDRESS, PRINTER_HOST } from "./network.js";

describe("printer host", () => {
  it("takes an IPv4 address or a host name", () => {
    for (const v of ["192.168.1.50", "10.0.0.1", "0.0.0.0", "255.255.255.255", "kitchen", "kitchen-printer.local", "PRINTER-2.Lan", "receipt-1.office.example"]) expect(PRINTER_HOST.test(v), v).toBe(true);
  });

  it("refuses numbers that only look like an address, and anything that is not a host", () => {
    for (const v of ["1.2.3", "999.1.1.1", "256.0.0.1", "192.168.1.50.7", "192.168.01.5", "1.2.3.", ".local", "a..b", "-printer", "printer-", "a b", "", "printer_1", `${"a".repeat(64)}.local`]) expect(PRINTER_HOST.test(v), v).toBe(false);
  });

  it("tells an IPv4 address apart", () => {
    expect(IPV4_ADDRESS.test("192.168.1.50")).toBe(true);
    expect(IPV4_ADDRESS.test("999.1.1.1")).toBe(false);
    expect(IPV4_ADDRESS.test("kitchen.local")).toBe(false);
  });
});
