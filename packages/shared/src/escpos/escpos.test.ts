import { describe, expect, it } from "vitest";
import {
  COLUMNS,
  DLE_EOT_STATUS,
  EscPosEncoder,
  SEQUENCES,
  bitmapToAscii,
  buildBillDocument,
  canEncodeSingleByte,
  center,
  columns,
  containsBytes,
  displayWidth,
  documentToText,
  encodeSingleByte,
  endsWithBytes,
  fit,
  formatDateTime,
  formatTime,
  glyph5x7,
  isWideChar,
  itemLine,
  justify,
  modifierLine,
  money,
  moneyRow,
  documentToBytes,
  text,
  noteLine,
  qtyColumn,
  renderBill,
  renderKitchenTicket,
  renderPrintJob,
  renderServiceSlip,
  renderTextAsImageDefault,
  rule,
  startsWithBytes,
  wrap,
  wrapWidths,
  BillDocumentSchema,
  KitchenTicketSchema,
  PrintJobPayloadSchema,
  PrinterProfileSchema,
  ServiceSlipSchema,
  type BillDocument,
  type KitchenTicket,
  type PaperWidth,
  type PrinterProfile,
  type ServiceSlip,
  type TicketHeader,
} from "./index.js";
import { buildKitchenTicketDocument } from "./templates.js";

// ---------------------------------------------------------------------------
// Fixtures

const PROFILES: Record<PaperWidth, PrinterProfile> = {
  "80mm": { width: "80mm", code_page_cjk: false, cut: true },
  "58mm": { width: "58mm", code_page_cjk: false, cut: true },
};
const WIDTHS: PaperWidth[] = ["80mm", "58mm"];

const dineInHeader: TicketHeader = {
  outlet_name: "Sail Kopitiam Tanjong Pagar",
  brand_name: "Sail Kopitiam",
  order_no: "P-0042",
  order_type: "dine_in",
  table_name: "12",
  pax: 4,
  server_name: "Amy",
  station_name: "Front counter",
  printed_at: "2026-11-04T19:42:00+08:00",
  job_id: "8f3a2c1d",
  round_no: 2,
  time_zone: "Asia/Singapore",
  locale: "en-SG",
};

const pickupHeader: TicketHeader = {
  outlet_name: "Sail Kopitiam Tanjong Pagar",
  brand_name: "Sail Kopitiam",
  order_no: "P-0043",
  order_type: "pickup",
  customer_ref: { name: "Ben Tan", mobile: "9123 4567" },
  server_name: "Amy",
  printed_at: "2026-11-04T19:45:00+08:00",
  job_id: "c0ffee01",
  ready_by: "2026-11-04T20:05:00+08:00",
  time_zone: "Asia/Singapore",
  locale: "en-SG",
};

const deliveryHeader: TicketHeader = {
  ...pickupHeader,
  order_no: "P-0044",
  order_type: "delivery",
  job_id: "d3110e01",
  delivery_address: "Blk 123 Tanjong Pagar Plaza #05-67, Singapore 081234",
  delivery_notes: "Leave at the door, call on arrival",
};

const kitchenTicket: KitchenTicket = {
  header: { ...dineInHeader, order_notes: "Allergy: shellfish. Birthday, candle on the dessert" },
  kind: "kitchen",
  lines: [
    { quantity: 2, name: "Laksa", modifiers: ["Extra chilli", "No cockles"], notes: "less spicy please", seat_no: 1 },
    { quantity: 1, name: "Kopi C kosong", modifiers: [], seat_no: 2 },
    {
      quantity: 12,
      name: "Hainanese chicken rice set with extra steamed chicken and achar",
      modifiers: ["Large", "Chicken thigh instead of breast"],
      notes: "Allergy: peanuts. Serve with the mains",
    },
  ],
  copy_no: 1,
  copies: 2,
};

const voidTicket: KitchenTicket = {
  header: { ...dineInHeader, job_id: "v01d0001", round_no: undefined },
  kind: "void",
  lines: [{ quantity: 1, name: "Kopi C kosong", modifiers: [], seat_no: 2 }],
};

const reprintTicket: KitchenTicket = {
  header: deliveryHeader,
  kind: "reprint",
  lines: [{ quantity: 1, name: "Nasi lemak", modifiers: ["Add fried egg"], notes: "no peanuts" }],
  copy_no: 1,
  copies: 1,
};

/**
 * Courses: a plain Send of everything (two courses and a line with no course) and the order's held courses. Lines come
 * in the order the register sends them (by line sort), not grouped.
 */
const starters = { course_no: 1, name: "Starters" };
const mains = { course_no: 2, name: "Mains" };
const coursedTicket: KitchenTicket = {
  header: { ...dineInHeader, job_id: "c0a5e001" },
  kind: "kitchen",
  lines: [
    { quantity: 2, name: "Satay", modifiers: ["Extra sauce"], seat_no: 1, course: starters },
    { quantity: 1, name: "Beef rendang", modifiers: [], notes: "medium", seat_no: 2, course: mains },
    { quantity: 1, name: "Prawn crackers", modifiers: [] },
    { quantity: 1, name: "Popiah", modifiers: [], course: starters },
  ],
  copy_no: 1,
  copies: 1,
};
const heldCoursedTicket: KitchenTicket = {
  header: { ...dineInHeader, job_id: "c0a5e002", round_no: 1 },
  kind: "kitchen",
  lines: [
    { quantity: 1, name: "Prawn crackers", modifiers: [] },
    { quantity: 2, name: "Satay", modifiers: ["Extra sauce"], seat_no: 1, course: starters },
  ],
  held_courses: ["Mains", "Desserts"],
  copy_no: 1,
  copies: 1,
};
const coursedVoid: KitchenTicket = {
  header: { ...dineInHeader, job_id: "c0a5e003" },
  kind: "void",
  lines: [{ quantity: 1, name: "Beef rendang", modifiers: [], seat_no: 2, course: mains }],
};

const receiptExclusive: BillDocument = {
  header: { ...dineInHeader, job_id: "b1110001" },
  kind: "receipt",
  currency: "SGD",
  currency_exponent: 2,
  check_label: "Bill 2 of 3",
  lines: [
    { quantity: 2, name: "Laksa", unit_price: 1600, amount: 3300, modifiers: [{ name: "Extra chilli", price: 100 }], seat_no: 1 },
    { quantity: 1, name: "Kopi C kosong", unit_price: 180, amount: 180, modifiers: [{ name: "Less sweet", price: 0 }], seat_no: 2 },
    { quantity: 1, name: "Tiger beer tower 3L", unit_price: 4200, amount: 1400, modifiers: [], share: "1/3" },
  ],
  adjustments: [
    { name: "Member 10% off", amount: -488, kind: "discount" },
    { name: "Service charge 10%", amount: 439, kind: "fee" },
  ],
  totals: { subtotal: 4880, discount_total: -488, fee_total: 439, tax_total: 435, total: 5266, tax_mode: "exclusive", taxes: [{ name: "GST 9%", bps: 900, amount: 435 }] },
  payments: [{ tender: "Card", amount: 5266, reference: "A1B2" }],
  invoice_no: "INV-000123",
  footer_lines: ["Thank you for dining with us", "GST registered. Prices exclude GST where shown."],
  outlet_phone: "6123 4567",
  business_registration: { label: "UEN", value: "201234567A" },
  digital_receipt_url: "https://r.sail.example/8f3a2c1d",
};

const receiptInclusiveCash: BillDocument = {
  header: { ...dineInHeader, job_id: "b1110002" },
  kind: "receipt",
  currency: "SGD",
  currency_exponent: 2,
  check_label: "Bill 1",
  lines: [
    { quantity: 2, name: "Laksa", unit_price: 1600, amount: 3300, modifiers: [{ name: "Extra chilli", price: 100 }] },
    { quantity: 1, name: "Kopi C kosong", unit_price: 180, amount: 180, modifiers: [] },
    { quantity: 1, name: "Tiger beer tower 3L", unit_price: 1400, amount: 1400, modifiers: [] },
  ],
  adjustments: [{ name: "Service charge 10%", amount: 488, kind: "fee" }],
  totals: { subtotal: 4880, discount_total: 0, fee_total: 488, tax_total: 443, total: 5368, tax_mode: "inclusive", taxes: [{ name: "GST 9%", bps: 900, amount: 443 }] },
  payments: [{ tender: "Cash", amount: 5370, rounding_cents: 2, change: 630 }],
  footer_lines: ["Thank you for dining with us"],
};

const prebill: BillDocument = {
  ...receiptInclusiveCash,
  header: { ...dineInHeader, job_id: "b1110003" },
  kind: "prebill",
  payments: undefined,
  balance: 5368,
  footer_lines: ["This is not a receipt"],
};

const refundReceipt: BillDocument = {
  header: { ...dineInHeader, job_id: "b1110004", round_no: undefined },
  kind: "refund_receipt",
  currency: "SGD",
  currency_exponent: 2,
  check_label: "Bill 1",
  lines: [{ quantity: 1, name: "Laksa", unit_price: 1600, amount: -1600, modifiers: [] }],
  adjustments: [{ name: "Service charge 10%", amount: -160, kind: "fee" }],
  totals: { subtotal: -1600, discount_total: 0, fee_total: -160, tax_total: -158, total: -1918, tax_mode: "exclusive", taxes: [{ name: "GST 9%", bps: 900, amount: -158 }] },
  payments: [{ tender: "Card", amount: -1918, reference: "R-77" }],
  invoice_no: "INV-000120",
  credit_note_no: "CN-000045",
  original_check_no: "P-0041/1",
  original_date: "2026-11-03",
  refund_reason: "Late dish",
  outlet_phone: "6123 4567",
  business_registration: { label: "UEN", value: "201234567A" },
};

const serviceSlip: ServiceSlip = {
  header: { ...dineInHeader, job_id: "5e7v1ce1", round_no: undefined, station_name: undefined },
  request_type: "Call for bill",
  guest_name: "Ben",
};

const cjkTicket: KitchenTicket = {
  header: dineInHeader,
  kind: "kitchen",
  lines: [{ quantity: 1, name: "叻沙 Laksa", modifiers: ["加辣 Extra chilli"], seat_no: 1 }],
};

const INIT = Uint8Array.of(0x1b, 0x40);
const CJK_UTF8 = new TextEncoder().encode("叻沙");

function expectFrame(bytes: Uint8Array, cut: boolean) {
  expect(startsWithBytes(bytes, INIT)).toBe(true);
  expect(endsWithBytes(bytes, SEQUENCES.partialCut)).toBe(cut);
}

// ---------------------------------------------------------------------------
// Golden files

describe("templates (golden text at both widths)", () => {
  for (const width of WIDTHS) {
    const profile = PROFILES[width];
    const cols = COLUMNS[width];
    const fitsColumns = (text: string) => {
      for (const line of text.split("\n")) expect(displayWidth(line)).toBeLessThanOrEqual(cols);
    };

    describe(width, () => {
      it("kitchen ticket", () => {
        const out = renderKitchenTicket(kitchenTicket, profile);
        expect(out.text).toMatchSnapshot();
        expectFrame(out.bytes, true);
        fitsColumns(out.text);
        for (const needle of ["P-0042", "Dine-in", "Table 12, 4 pax", "Round 2", "Server: Amy", "7:42 pm", "S1", "* LESS SPICY PLEASE", "+ Extra chilli", "Copy 1 of 2"]) {
          expect(out.text).toContain(needle);
        }
        // The order's note, in the header for every line (wrapped at 58mm).
        expect(out.text.replace(/\s+/g, " ")).toContain("Order note: Allergy: shellfish. Birthday, candle on the dessert");
        expect(out.text).not.toContain("VOID");
        // The job's id is for support, not the cook: a kitchen ticket does not print it.
        expect(out.text).not.toContain("Job ");
        expect(out.text).not.toContain("8f3a2c1d");
      });

      it("an order note prints on kitchen tickets, never on a bill", () => {
        const bill = renderBill({ ...receiptExclusive, header: { ...receiptExclusive.header, order_notes: "Allergy: shellfish" } }, profile);
        expect(bill.text).not.toContain("shellfish");
        expect(renderKitchenTicket({ ...voidTicket, header: { ...voidTicket.header, order_notes: "Allergy: shellfish" } }, profile).text).toContain("Order note: Allergy: shellfish");
      });

      it("a line's allergy flags print in bold, upper case, right under the item; none prints nothing", () => {
        const flagged: KitchenTicket = { ...kitchenTicket, lines: [{ quantity: 1, name: "Satay", modifiers: ["Extra sauce"], notes: "well done", allergy_flags: ["milk", "peanuts"] }, { quantity: 1, name: "Kopi", modifiers: [] }] };
        const out = renderKitchenTicket(flagged, profile);
        fitsColumns(out.text);
        expectFrame(out.bytes, true);
        const rows = out.text.split("\n");
        const at = rows.findIndex((r) => r.includes("ALLERGY: PEANUTS, MILK"));
        expect(at).toBeGreaterThan(0);
        expect(rows[at - 1]).toContain("Satay");
        expect(rows[at + 1]).toContain("+ Extra sauce");
        expect(out.text.match(/ALLERGY:/g)).toHaveLength(1);
        const doc = buildKitchenTicketDocument(flagged, cols);
        expect(doc.find((l) => l.kind === "text" && l.text.includes("ALLERGY:"))).toMatchObject({ bold: true });
        // A reprint is the same document under a REPRINT banner: the flags print again.
        expect(renderKitchenTicket({ ...flagged, kind: "reprint", banner: "REPRINT" }, profile).text).toContain("ALLERGY: PEANUTS, MILK");
        // A line with no flags prints none (the golden kitchen ticket above, unchanged, has none flagged).
        expect(rows[rows.findIndex((r) => r.includes("Kopi")) + 1]).not.toContain("ALLERGY");
      });

      it("void ticket", () => {
        const out = renderKitchenTicket(voidTicket, profile);
        expect(out.text).toMatchSnapshot();
        expectFrame(out.bytes, true);
        fitsColumns(out.text);
        expect(out.text).toContain("VOID");
        expect(out.text).toContain("Kopi C kosong");
      });

      it("reprint ticket (delivery)", () => {
        const out = renderKitchenTicket(reprintTicket, profile);
        expect(out.text).toMatchSnapshot();
        expectFrame(out.bytes, true);
        fitsColumns(out.text);
        for (const needle of ["REPRINT", "Delivery", "Ben Tan 9123 4567", "Ready by 8:05 pm", "Deliver to:", "Notes:"]) expect(out.text).toContain(needle);
      });

      it("kitchen ticket with no table or customer prints the order type once (user test T4 #5)", () => {
        const header: TicketHeader = { ...dineInHeader, order_type: "takeaway", table_name: undefined, pax: undefined, customer_ref: undefined, round_no: undefined, job_id: "7a6e0001" };
        const out = renderKitchenTicket({ header, kind: "kitchen", lines: [{ quantity: 1, name: "Kopi", modifiers: [] }] }, profile);
        fitsColumns(out.text);
        expect(out.text.split("Takeaway").length - 1).toBe(1);
        const dineIn = renderKitchenTicket({ header: { ...header, order_type: "dine_in" }, kind: "kitchen", lines: [{ quantity: 1, name: "Kopi", modifiers: [] }] }, profile);
        expect(dineIn.text.split("Dine-in").length - 1).toBe(1);
      });

      it("kitchen ticket with courses: no-course lines first, then a heading per course in course order", () => {
        const out = renderKitchenTicket(coursedTicket, profile);
        expect(out.text).toMatchSnapshot();
        expectFrame(out.bytes, true);
        fitsColumns(out.text);
        const rows = out.text.split("\n");
        const at = (needle: string) => rows.findIndex((r) => r.includes(needle));
        expect(at("Prawn crackers")).toBeGreaterThan(-1);
        expect(at("Prawn crackers")).toBeLessThan(at("-- Starters --"));
        expect(at("-- Starters --")).toBeLessThan(at("Satay"));
        expect(at("Satay")).toBeLessThan(at("Popiah"));
        expect(at("Popiah")).toBeLessThan(at("-- Mains --"));
        expect(at("-- Mains --")).toBeLessThan(at("Beef rendang"));
        // The round stays in the header: it is what the display ticket and a reprint are known by.
        expect(out.text).toContain("Round 2");
        expect(out.text).not.toContain("Held:");
      });

      it("kitchen ticket with held courses: a short footer names them", () => {
        const out = renderKitchenTicket(heldCoursedTicket, profile);
        expect(out.text).toMatchSnapshot();
        expectFrame(out.bytes, true);
        fitsColumns(out.text);
        expect(out.text).toContain("Held: Mains, Desserts");
        expect(out.text.indexOf("Held: Mains, Desserts")).toBeGreaterThan(out.text.indexOf("Satay"));
        expect(out.text.indexOf("Held: Mains, Desserts")).toBeLessThan(out.text.indexOf("Copy 1 of 1"));
        expect(out.text).not.toContain("HOLD");
      });

      it("held courses with counts, as the kitchen display says them; a job queued with names alone still prints them", () => {
        const counted = renderKitchenTicket({ ...heldCoursedTicket, held_courses: [{ name: "Mains", quantity: 2 }, { name: "Desserts", quantity: 1 }] }, profile);
        fitsColumns(counted.text);
        expect(counted.text).toContain("Held: Mains 2, Desserts 1");
        // Plain ASCII, so it prints the same on every printer code page (no middle dot).
        expect(counted.text).not.toContain("\u00b7");
        expect(counted.text.indexOf("Held: Mains 2")).toBeLessThan(counted.text.indexOf("Copy 1 of 1"));
        // The old shape (string[]), as a job written before the counts carries it: unchanged.
        expect(renderKitchenTicket(heldCoursedTicket, profile).text).toContain("Held: Mains, Desserts");
      });

      it("void ticket for a coursed line: the heading too", () => {
        const out = renderKitchenTicket(coursedVoid, profile);
        expect(out.text).toMatchSnapshot();
        expectFrame(out.bytes, true);
        fitsColumns(out.text);
        expect(out.text).toContain("VOID");
        expect(out.text.indexOf("-- Mains --")).toBeLessThan(out.text.indexOf("Beef rendang"));
      });

      it("a course name as long as the list allows still fits the paper", () => {
        const long = { course_no: 1, name: "Chef's tasting selection, part" };
        const out = renderKitchenTicket({ ...heldCoursedTicket, lines: [{ quantity: 1, name: "Satay", modifiers: [], course: long }], held_courses: [long.name, "Desserts and cheese plates"] }, profile);
        fitsColumns(out.text);
        expect(out.text.replace(/\s+/g, " ")).toContain(long.name);
      });

      /** The rows between the rule under the printed time and the first item: the ticket's first course heading. */
      const headingRows = (text: string, item: string) => {
        const rows = text.split("\n");
        const from = rows.findIndex((r) => r.includes("7:42 pm")) + 1;
        return rows.slice(from + 1, rows.findIndex((r) => r.includes(item))).map((r) => r.trimEnd());
      };

      it("a 30-character course name: the heading fits the paper on one line, every word whole", () => {
        const name = "Chef's tasting selection, part";
        expect(name).toHaveLength(30);
        const out = renderKitchenTicket({ ...coursedVoid, header: { ...dineInHeader, job_id: "c0a5e004" }, lines: [{ quantity: 1, name: "Satay", modifiers: [], course: { course_no: 1, name } }] }, profile);
        // 80 mm has room for the dashes; at 58 mm "-- Name --" is 36 columns, so the name stands alone.
        expect(headingRows(out.text, "Satay")).toEqual([cols >= 36 ? `-- ${name} --` : name]);
        expectFrame(out.bytes, true);
        fitsColumns(out.text);
        expect(out.text).toMatchSnapshot();
      });

      it("a course name too wide for the dashes, in wide characters, measures by display width as item names do", () => {
        const name = "季節のおまかせ前菜盛り合わせ特選"; // 16 characters, 32 columns
        const out = renderKitchenTicket({ ...coursedVoid, header: { ...dineInHeader, job_id: "c0a5e005" }, lines: [{ quantity: 1, name: "Satay", modifiers: [], course: { course_no: 1, name } }] }, profile);
        fitsColumns(out.text);
        expect(headingRows(out.text, "Satay")).toEqual([cols >= 38 ? `-- ${name} --` : name]);
      });

      it("a course name wider than the paper wraps between words, as an item name does, and never splits a word that fits", () => {
        const name = "Shared plates for the whole table"; // wider than 32 columns once the dashes are added, and on its own
        const out = renderKitchenTicket({ ...coursedVoid, header: { ...dineInHeader, job_id: "c0a5e006" }, lines: [{ quantity: 1, name: "Satay", modifiers: [], course: { course_no: 1, name } }] }, profile);
        fitsColumns(out.text);
        const rows = headingRows(out.text, "Satay");
        expect(rows.join(" ").replace(/^-- | --$/g, "")).toBe(name);
        expect(rows).toEqual(cols >= 39 ? [`-- ${name} --`] : ["Shared plates for the whole", "table"]);
      });

      it("receipt, GST exclusive, card", () => {
        const out = renderBill(receiptExclusive, profile);
        expect(out.text).toMatchSnapshot();
        expectFrame(out.bytes, true);
        fitsColumns(out.text);
        for (const needle of [
          "Receipt",
          "Bill 2 of 3",
          "Tel 6123 4567",
          "UEN 201234567A",
          "Invoice INV-000123",
          "Member 10% off",
          "−$4.88",
          "Service charge 10%",
          "GST 9%",
          "$52.66",
          "Card A1B2",
          "share 1/3",
          "S1",
          "Thank you for dining with us",
          "https://r.sail.example/8f3a2c1d",
        ]) {
          expect(out.text).toContain(needle);
        }
        expect(out.text).not.toContain("(included)");
        expect(out.text).not.toContain("Cash rounding");
      });

      it("receipt, GST inclusive, cash with rounding and change", () => {
        const out = renderBill(receiptInclusiveCash, profile);
        expect(out.text).toMatchSnapshot();
        expectFrame(out.bytes, true);
        fitsColumns(out.text);
        for (const needle of ["GST 9% (included)", "Cash rounding", "$0.02", "Change", "$6.30", "$53.70"]) expect(out.text).toContain(needle);
      });

      it("pre-bill", () => {
        const out = renderBill(prebill, profile);
        expect(out.text).toMatchSnapshot();
        expectFrame(out.bytes, true);
        fitsColumns(out.text);
        expect(out.text).toContain("Pre-bill");
        expect(out.text).toContain("Balance due");
        expect(out.text).not.toContain("Change");
      });

      it("refund receipt", () => {
        const out = renderBill(refundReceipt, profile);
        expect(out.text).toMatchSnapshot();
        expectFrame(out.bytes, true);
        fitsColumns(out.text);
        for (const needle of ["Refund receipt", "Refund of bill P-0041/1", "Bill date 3 Nov 2026", "Credit note CN-000045", "Reason: Late dish", "−$19.18", "Refund total", "Card R-77"]) {
          expect(out.text).toContain(needle);
        }
      });

      it("service slip", () => {
        const out = renderServiceSlip(serviceSlip, profile);
        expect(out.text).toMatchSnapshot();
        expectFrame(out.bytes, true);
        fitsColumns(out.text);
        for (const needle of ["Service request", "Call for bill", "Table 12", "Guest: Ben", "P-0042", "Job 5e7v1ce1"]) expect(out.text).toContain(needle);
      });
    });
  }

  it("omits the cut sequence when the profile says so, and beeps before cutting when asked", () => {
    const noCut = renderServiceSlip(serviceSlip, { width: "80mm", code_page_cjk: false, cut: false });
    expectFrame(noCut.bytes, false);
    const beep = renderServiceSlip(serviceSlip, { width: "80mm", code_page_cjk: false, cut: true, beep: true });
    expectFrame(beep.bytes, true);
    expect(containsBytes(beep.bytes, Uint8Array.of(0x1b, 0x42))).toBe(true);
    expect(containsBytes(noCut.bytes, Uint8Array.of(0x1b, 0x42))).toBe(false);
  });

  it("renderPrintJob dispatches on the template name", () => {
    const profile = PROFILES["80mm"];
    expect(renderPrintJob({ template: "kitchen_ticket", data: kitchenTicket }, profile).text).toBe(renderKitchenTicket(kitchenTicket, profile).text);
    expect(renderPrintJob({ template: "bill", data: prebill }, profile).text).toBe(renderBill(prebill, profile).text);
    expect(renderPrintJob({ template: "service_slip", data: serviceSlip }, profile).text).toBe(renderServiceSlip(serviceSlip, profile).text);
  });

  it("is deterministic", () => {
    const a = renderBill(receiptExclusive, PROFILES["80mm"]);
    const b = renderBill(receiptExclusive, PROFILES["80mm"]);
    expect(a.text).toBe(b.text);
    expect(Buffer.from(a.bytes).equals(Buffer.from(b.bytes))).toBe(true);
  });

  it("uses the true minus sign in text and hyphen-minus on the wire", () => {
    const out = renderBill(refundReceipt, PROFILES["80mm"]);
    expect(out.text).toContain("−$19.18");
    expect(containsBytes(out.bytes, new TextEncoder().encode("-$19.18"))).toBe(true);
    expect(containsBytes(out.bytes, new TextEncoder().encode("−"))).toBe(false);
  });

  it("prints a cash tip between the rounding and the change, so the cash rows add up to what was handed over", () => {
    const out = renderBill({ ...receiptInclusiveCash, payments: [{ tender: "Cash", amount: 5368, rounding_cents: 2, tip: 500, change: 130 }] }, PROFILES["80mm"]).text;
    const at = (label: string) => out.search(new RegExp(`^${label} `, "m"));
    expect(out).toMatch(/^Tip +\$5\.00$/m);
    expect(at("Cash rounding")).toBeLessThan(at("Tip"));
    expect(at("Tip")).toBeLessThan(at("Change"));
    expect(renderBill(receiptInclusiveCash, PROFILES["80mm"]).text).not.toMatch(/^Tip /m);
  });

  it("prints the register's Charged figure after the tip and before the change, as the phone receipt does (L6)", () => {
    // 53.68 + 0.02 rounding + 5.00 tip: the register's own figure is printed, not one added up here.
    const out = renderBill({ ...receiptInclusiveCash, payments: [{ tender: "Cash", amount: 5368, rounding_cents: 2, tip: 500, change: 130, charged: 5870 }] }, PROFILES["80mm"]).text;
    const at = (label: string) => out.search(new RegExp(`^${label} `, "m"));
    expect(out).toMatch(/^Charged +\$58\.70$/m);
    expect(at("Tip")).toBeLessThan(at("Charged"));
    expect(at("Charged")).toBeLessThan(at("Change"));
    expect(renderBill({ ...receiptInclusiveCash, payments: [{ tender: "Card", amount: 5368, tip: 200, charged: 5568 }] }, PROFILES["58mm"]).text).toMatch(/^Charged +\$55\.68$/m);
    expect(renderBill(receiptInclusiveCash, PROFILES["80mm"]).text).not.toMatch(/^Charged /m);
  });

  it("labels each tax row with its component name and formats money in the document's currency and locale", () => {
    const vat: BillDocument = {
      ...receiptInclusiveCash,
      header: { ...dineInHeader, time_zone: "Europe/Berlin", locale: "de-DE" },
      currency: "EUR",
      adjustments: [],
      totals: { subtotal: 4880, discount_total: 0, fee_total: 0, tax_total: 643, total: 4880, tax_mode: "inclusive", taxes: [{ name: "VAT 19%", bps: 1900, amount: 543 }, { name: "VAT 7%", bps: 700, amount: 100 }] },
      payments: [{ tender: "Karte", amount: 4880 }],
      business_registration: { label: "HRB", value: "12345" },
      tax_registration: { label: "USt-IdNr.", value: "DE123456789" },
    };
    const out = renderBill(vat, PROFILES["80mm"]).text;
    expect(out).toContain("VAT 19% (included)");
    expect(out).toContain("VAT 7% (included)");
    expect(out).toContain("5,43\u00a0€");
    expect(out).toContain("48,80\u00a0€");
    expect(out).toContain("USt-IdNr. DE123456789");
    expect(out).toContain("HRB 12345");
    expect(out).not.toContain("GST");
    const sales: BillDocument = { ...vat, currency: "USD", header: { ...vat.header, locale: "en-US", time_zone: "America/New_York" }, totals: { ...vat.totals, tax_mode: "exclusive", total: 5523, taxes: [{ name: "State sales tax", bps: 400, amount: 195 }, { name: "Local sales tax", bps: 450, amount: 220 }] } };
    const us = renderBill(sales, PROFILES["58mm"]).text;
    expect(us).toMatch(/State sales tax +\$1\.95/);
    expect(us).toMatch(/Local sales tax +\$2\.20/);
  });

  it("prints the seller's legal name, when the outlet has one, centred just above its registration numbers; without one, no name line", () => {
    const registered: BillDocument = { ...receiptInclusiveCash, business_registration: { label: "UEN", value: "201234567A" }, tax_registration: { label: "GST Reg No", value: "M90312345X" } };
    for (const profile of [PROFILES["80mm"], PROFILES["58mm"]]) {
      const lines = renderBill({ ...registered, legal_name: "Harbour Quay Pte. Ltd." }, profile).text.split("\n").map((l) => l.trim());
      const at = lines.indexOf("Harbour Quay Pte. Ltd.");
      expect(at).toBeGreaterThan(0);
      expect(lines.slice(at + 1, at + 3)).toEqual(["UEN 201234567A", "GST Reg No M90312345X"]);
      // The brand and outlet lines are still first.
      expect(lines.slice(0, at).join(" ")).toContain("Kopitiam");
      // Without a legal name the receipt is exactly as before: the golden snapshots above ("templates (golden text at
      // both widths)", receiptInclusiveCash with its UEN) are unchanged.
      expect(renderBill(registered, profile).text).not.toContain("Harbour Quay Pte. Ltd.");
    }
    expect(BillDocumentSchema.safeParse({ ...registered, legal_name: "" }).success).toBe(false);
  });

  it("prints taxes lowest rate first, then by name, whatever order the register sent them in (C-8)", () => {
    const base: BillDocument = { ...receiptInclusiveCash, adjustments: [], totals: { subtotal: 4880, discount_total: 0, fee_total: 0, tax_total: 643, total: 4880, tax_mode: "inclusive", taxes: [{ name: "VAT 19%", bps: 1900, amount: 543 }, { name: "VAT 7%", bps: 700, amount: 100 }] } };
    const out = renderBill(base, PROFILES["80mm"]).text;
    expect(out.indexOf("VAT 7% (included)")).toBeGreaterThan(-1);
    expect(out.indexOf("VAT 7% (included)")).toBeLessThan(out.indexOf("VAT 19% (included)"));
    const same: BillDocument = { ...base, totals: { ...base.totals, tax_mode: "exclusive", taxes: [{ name: "State sales tax", bps: 400, amount: 195 }, { name: "Local sales tax", bps: 400, amount: 220 }, { name: "City tax", bps: 100, amount: 50 }] } };
    const us = renderBill(same, PROFILES["58mm"]).text;
    const at = (n: string) => us.indexOf(n);
    expect(at("City tax")).toBeGreaterThan(-1);
    expect(at("City tax")).toBeLessThan(at("Local sales tax"));
    expect(at("Local sales tax")).toBeLessThan(at("State sales tax"));
  });

  it("prints a time zone other than Singapore when the header says so", () => {
    expect(formatDateTime("2026-11-04T19:42:00+08:00", "Asia/Singapore", "en-SG")).toBe("4 Nov 2026, 7:42 pm");
    expect(formatDateTime("2026-11-04T19:42:00+08:00", "Asia/Kuala_Lumpur", "en-SG")).toBe("4 Nov 2026, 7:42 pm");
    expect(formatDateTime("2026-11-04T19:42:00+08:00", "UTC", "en-SG")).toBe("4 Nov 2026, 11:42 am");
    expect(formatDateTime("2026-11-04T19:42:00+08:00", "Europe/Berlin", "de-DE")).toBe("4. Nov. 2026, 12:42");
    expect(formatTime("2026-11-04T19:42:00+08:00", "America/New_York", "en-US")).toBe("6:42 AM");
  });
});

// ---------------------------------------------------------------------------
// CJK fallback

describe("CJK item names", () => {
  it("rasterises lines with CJK text when the printer has no CJK code page", () => {
    let calls: string[] = [];
    const out = renderKitchenTicket(
      cjkTicket,
      { width: "80mm", code_page_cjk: false, cut: true },
      {
        renderTextAsImage: (text, widthDots, style) => {
          calls.push(text);
          expect(widthDots).toBe(576);
          return renderTextAsImageDefault(text, widthDots, style);
        },
      },
    );
    expect(out.text).toContain("叻沙 Laksa");
    expect(calls.some((c) => c.includes("叻沙 Laksa"))).toBe(true);
    expect(calls.some((c) => c.includes("加辣 Extra chilli"))).toBe(true);
    expect(calls).toHaveLength(2); // only the two CJK lines; everything else goes as text
    expect(containsBytes(out.bytes, SEQUENCES.rasterHeader)).toBe(true);
    expect(containsBytes(out.bytes, CJK_UTF8)).toBe(false);
    expect(containsBytes(out.bytes, SEQUENCES.kanjiOn)).toBe(false);
    expectFrame(out.bytes, true);

    // The default renderer is used when no hook is given, and is deterministic.
    calls = [];
    const a = renderKitchenTicket(cjkTicket, PROFILES["80mm"]);
    const b = renderKitchenTicket(cjkTicket, PROFILES["80mm"]);
    expect(Buffer.from(a.bytes).equals(Buffer.from(b.bytes))).toBe(true);
    expect(containsBytes(a.bytes, SEQUENCES.rasterHeader)).toBe(true);
  });

  it("sends CJK text in Kanji mode when the printer has the code page", () => {
    const out = renderKitchenTicket(cjkTicket, { width: "80mm", code_page_cjk: true, cut: true });
    expect(out.text).toContain("叻沙 Laksa");
    expect(containsBytes(out.bytes, SEQUENCES.rasterHeader)).toBe(false);
    expect(containsBytes(out.bytes, SEQUENCES.kanjiOn)).toBe(true);
    expect(containsBytes(out.bytes, SEQUENCES.kanjiOff)).toBe(true);
    expect(containsBytes(out.bytes, CJK_UTF8)).toBe(true);
  });

  it("lets the server inject the CJK byte encoder", () => {
    const marker = Uint8Array.of(0xaa, 0xbb, 0xcc, 0xdd);
    const out = renderKitchenTicket(cjkTicket, { width: "80mm", code_page_cjk: true, cut: true }, { encodeCjk: () => marker });
    expect(containsBytes(out.bytes, marker)).toBe(true);
    expect(containsBytes(out.bytes, CJK_UTF8)).toBe(false);
  });

  it("default raster: full width, one cell row high, wide chars take two cells, ASCII glyphs are drawn", () => {
    const bmp = renderTextAsImageDefault("叻 A", 576, { align: "left", width: 1, height: 1 });
    expect(bmp.width).toBe(576);
    expect(bmp.height).toBe(24);
    expect(bmp.data.length).toBe(72 * 24);
    const art = bitmapToAscii(bmp);
    const rows = art.split("\n");
    // Placeholder box: outline pixels at x=1 and x=22 on an inner row.
    expect(rows[12]![1]).toBe("#");
    expect(rows[12]![22]).toBe("#");
    // The "A" cell starts at x = 36 (after the 24-dot placeholder and a 12-dot space); its crossbar row is inked.
    const aCell = rows.map((r) => r.slice(36, 48));
    expect(aCell.some((r) => r.includes("#"))).toBe(true);
    expect(aCell[0]).toBe("............"); // top margin is clear
    // Nothing is drawn past the text.
    expect(rows.every((r) => !r.slice(48).includes("#"))).toBe(true);

    const big = renderTextAsImageDefault("叻", 384, { align: "center", width: 2, height: 2 });
    expect(big.height).toBe(48);
    expect(big.width).toBe(384);
    // Centred: 48 dots of glyph in 384 -> starts at 168.
    expect(bitmapToAscii(big).split("\n")[24]!.indexOf("#")).toBe(168 + 2);
  });

  it("glyph table covers printable ASCII and maps the minus sign", () => {
    expect(glyph5x7(0x41)).toEqual([0x7e, 0x11, 0x11, 0x11, 0x7e]); // A
    expect(glyph5x7(0x2212)).toEqual(glyph5x7(0x2d));
    expect(glyph5x7(0x4e00)).toEqual(glyph5x7(0x3f)); // unknown -> ?
    for (let cp = 0x20; cp <= 0x7e; cp++) expect(glyph5x7(cp)).toHaveLength(5);
  });
});

// ---------------------------------------------------------------------------
// Layout helpers

describe("layout", () => {
  it("counts CJK characters as two columns", () => {
    expect(isWideChar("叻".codePointAt(0)!)).toBe(true);
    expect(isWideChar("A".codePointAt(0)!)).toBe(false);
    expect(displayWidth("叻沙 Laksa")).toBe(10);
    expect(displayWidth("Laksa")).toBe(5);
    expect(displayWidth("")).toBe(0);
  });

  it("rules fill the width", () => {
    expect(rule(48)).toBe("-".repeat(48));
    expect(rule(32, "=")).toBe("=".repeat(32));
  });

  it("centres text at 48 and 32 columns, and by physical width for double-width lines", () => {
    expect(center("Receipt", 48)).toBe(" ".repeat(20) + "Receipt");
    expect(center("Receipt", 32)).toBe(" ".repeat(12) + "Receipt");
    expect(center("VOID", 48, 2)).toBe(" ".repeat(20) + "VOID");
    expect(center("VOID", 32, 2)).toBe(" ".repeat(12) + "VOID");
    expect(center("A very long banner that cannot fit", 32, 2)).toBe("A very long bann");
  });

  it("wraps words, indents continuation lines and hard-breaks long tokens", () => {
    expect(wrap("Hainanese chicken rice set with extra steamed chicken and achar", 32, { indent: 3 })).toEqual([
      "Hainanese chicken rice set with",
      "   extra steamed chicken and",
      "   achar",
    ]);
    expect(wrap("abcdefghijklmnopqrstuvwxyz0123456789", 10)).toEqual(["abcdefghij", "klmnopqrst", "uvwxyz0123", "456789"]);
    expect(wrap("叻沙叻沙叻沙", 7)).toEqual(["叻沙叻", "沙叻沙"]);
    expect(wrap("", 10)).toEqual([""]);
    expect(wrap("line one\nline two", 20)).toEqual(["line one", "line two"]);
  });

  it("justifies a label and a value on one line, wrapping long labels", () => {
    expect(justify("Subtotal", "$34.80", 48)).toEqual(["Subtotal" + " ".repeat(34) + "$34.80"]);
    expect(justify("Subtotal", "$34.80", 32)).toEqual(["Subtotal" + " ".repeat(18) + "$34.80"]);
    const long = justify("Hainanese chicken rice set with extra steamed chicken", "$192.00", 32);
    expect(long).toEqual(["Hainanese chicken rice", "   set with extra", "   steamed chicken       $192.00"]);
    for (const l of long) expect(displayWidth(l)).toBeLessThanOrEqual(32);
    // A value wider than the line goes on its own line.
    expect(justify("Total", "$" + "9".repeat(24), 32)).toEqual(["Total", " ".repeat(7) + "$" + "9".repeat(24)]);
  });

  it("puts two short texts on one line and falls back to two when they collide", () => {
    expect(columns("P-0042", "Dine-in", 48)).toEqual(["P-0042" + " ".repeat(35) + "Dine-in"]);
    expect(columns("4 Nov 2026, 7:42 pm", "Job 8f3a2c1d-very-long-identifier", 32)).toEqual([
      "4 Nov 2026, 7:42 pm",
      "Job".padStart(32),
      "8f3a2c1d-very-long-identifier".padStart(32),
    ]);
    expect(columns("4 Nov 2026, 7:42 pm", "Job 8f3a2c1d", 32)).toEqual(["4 Nov 2026, 7:42 pm Job 8f3a2c1d"]);
    expect(columns("only left", "", 48)).toEqual(["only left"]);
  });

  it("money rows use the given currency and locale and the true minus sign", () => {
    const sgd = { currency: "SGD", locale: "en-SG" };
    expect(moneyRow("Member 10% off", -488, 48, sgd)).toEqual(["Member 10% off" + " ".repeat(28) + "−$4.88"]);
    expect(moneyRow("Total", 123456789, 32, sgd)).toEqual(["Total" + " ".repeat(14) + "$1,234,567.89"]);
    // The full-width yen sign is the code page's ¥, one column, as on the PDFs.
    expect(moneyRow("Total", 1600, 32, { currency: "JPY", locale: "ja-JP" })).toEqual(["Total" + " ".repeat(21) + "¥1,600"]);
  });

  it("amounts print from the code page in Latin digits: the euro sign natively, a symbol the code page lacks as its ISO code", () => {
    expect(money(1250, { currency: "EUR", locale: "de-DE" })).toBe("12,50\u00a0€");
    expect(money(1250, { currency: "EUR", locale: "en-IE" })).toBe("€12.50");
    expect(money(2125, { currency: "KWD", locale: "ar-KW" })).toBe("2.125\u00a0KWD");
    expect(money(-2125, { currency: "KWD", locale: "ar-KW" })).toBe("−2.125\u00a0KWD");
    expect(money(1250, { currency: "INR", locale: "hi-IN" })).toMatch(/^INR\s?12\.50$/);
    expect(money(1250, { currency: "THB", locale: "th-TH" })).toMatch(/^THB\s?12\.50$/);
    expect(money(25000, { currency: "IRR", locale: "fa-IR" })).not.toMatch(/[\u06f0-\u06f9\u0660-\u0669\u200e\u200f]/);
    for (const [currency, locale] of [["EUR", "de-DE"], ["KWD", "ar-KW"], ["INR", "hi-IN"], ["JPY", "ja-JP"], ["IRR", "fa-IR"], ["THB", "th-TH"]] as const) expect(canEncodeSingleByte(money(123456, { currency, locale })), `${currency} ${locale}`).toBe(true);
    // The euro sign is WPC1252's 0x80, so the line goes out as text, not as a raster image or Kanji-mode bytes.
    expect([...encodeSingleByte("€1")]).toEqual([0x80, 0x31]);
    const bill = documentToBytes([text(moneyRow("Total", 1250, 32, { currency: "EUR", locale: "de-DE" })[0]!)], { width: "58mm", code_page_cjk: true, cut: false });
    expect([...bill]).toContain(0x80);
    expect([...bill]).not.toContain(0x1c); // no FS & (Kanji mode on)
  });

  it("item, modifier and note lines", () => {
    expect(qtyColumn(2)).toBe("2  ");
    expect(qtyColumn(12)).toBe("12 ");
    expect(itemLine(2, "Laksa", 48, "$32.00")).toEqual(["2  Laksa" + " ".repeat(34) + "$32.00"]);
    expect(itemLine(1, "Kopi C", 32)).toEqual(["1  Kopi C"]);
    expect(itemLine(12, "Hainanese chicken rice set with extra steamed chicken and achar", 32, "S1")).toEqual([
      "12 Hainanese chicken rice set",
      "   with extra steamed chicken",
      "   and achar                  S1",
    ]);
    expect(modifierLine("Extra chilli", 48)).toEqual(["   + Extra chilli"]);
    expect(modifierLine("Extra chilli", 48, { price: 100, fmt: { currency: "SGD", locale: "en-SG" } })).toEqual(["   + Extra chilli" + " ".repeat(26) + "$1.00"]);
    expect(noteLine("less spicy please", 48)).toEqual(["   * LESS SPICY PLEASE"]);
    expect(noteLine("a very long note that needs to wrap on narrow paper", 32)).toEqual([
      "   * A VERY LONG NOTE THAT NEEDS",
      "     TO WRAP ON NARROW PAPER",
    ]);
  });

  it("hard-breaks an unbroken word in one pass: a 1,000,000-character footer line lays out in the same lines as the old cut, in under 2 s", () => {
    // The hard break as it was: measure, cut and slice what is left for every piece (quadratic in the word's length).
    const oldWrap = (word: string, first: number, rest: number): string[] => {
      const lines: string[] = [];
      let current = "";
      while (word.length > 0) {
        const avail = Math.max(1, lines.length === 0 ? first : rest);
        if (current.length === 0 && displayWidth(word) > avail) {
          let head = fit(word, avail);
          if (head.length === 0) head = String.fromCodePoint(word.codePointAt(0)!);
          lines.push(head);
          word = word.slice(head.length);
        } else [current, word] = [word, ""];
      }
      return [...lines, current];
    };
    const unit = "Thanks叻沙😀a"; // ASCII, two-column CJK and a surrogate pair, so pieces end on either width
    const five = unit.repeat(Math.ceil(5000 / unit.length)).slice(0, 5000);
    for (const [first, rest] of [[48, 48], [32, 29], [1, 1], [3, 2]] as const) expect(wrapWidths(five, first, rest)).toEqual(oldWrap(five, first, rest));
    const million = unit.repeat(1_000_000 / unit.length);
    const started = performance.now();
    const doc = buildBillDocument({ ...receiptExclusive, footer_lines: [million] }, 48);
    expect(performance.now() - started).toBeLessThan(2000);
    const pieces = doc.flatMap((c) => (c.kind === "text" && c.align === "center" && /[叻沙😀]/u.test(c.text) ? [c.text] : []));
    expect(pieces.join("")).toBe(million);
    expect(pieces.every((p) => displayWidth(p) <= 48)).toBe(true);
  });

  it("hard-breaks with a NaN width as the old cut did, instead of looping forever", () => {
    expect(wrapWidths("abcdefghijklmnop qr", NaN, 5)).toEqual(["abcdefghijklmnop", "qr"]);
    expect(wrapWidths("abcdefghijklmnop qr", 5, NaN)).toEqual(["abcde", "fghijklmnop", "qr"]);
    expect(wrapWidths("abcdefghijklmnop qr", NaN, NaN)).toEqual(["abcdefghijklmnop", "qr"]);
  });

  it("documentToText applies alignment by padding and skips feeds", () => {
    const text = documentToText(
      [
        { kind: "text", text: "Left" },
        { kind: "text", text: "Mid", align: "center" },
        { kind: "text", text: "End", align: "right" },
        { kind: "feed", lines: 3 },
      ],
      32,
    );
    expect(text).toBe("Left\n" + " ".repeat(14) + "Mid\n" + " ".repeat(29) + "End\n");
  });
});

// ---------------------------------------------------------------------------
// Encoder

describe("encoder", () => {
  it("init selects the code page", () => {
    expect([...new EscPosEncoder().init().toBytes()]).toEqual([0x1b, 0x40, 0x1b, 0x74, 16]);
    expect([...new EscPosEncoder({ codePage: 0 }).init().toBytes()]).toEqual([0x1b, 0x40, 0x1b, 0x74, 0]);
  });

  it("emits the documented command bytes", () => {
    expect([...new EscPosEncoder().bold(true).bold(false).toBytes()]).toEqual([0x1b, 0x45, 1, 0x1b, 0x45, 0]);
    expect([...new EscPosEncoder().size(1, 1).size(2, 1).size(1, 2).size(2, 2).toBytes()]).toEqual([
      0x1d, 0x21, 0x00, 0x1d, 0x21, 0x10, 0x1d, 0x21, 0x01, 0x1d, 0x21, 0x11,
    ]);
    expect([...new EscPosEncoder().align("left").align("center").align("right").toBytes()]).toEqual([0x1b, 0x61, 0, 0x1b, 0x61, 1, 0x1b, 0x61, 2]);
    expect([...new EscPosEncoder().feed(3).toBytes()]).toEqual([0x1b, 0x64, 3]);
    expect([...new EscPosEncoder().cut().toBytes()]).toEqual([0x1d, 0x56, 66, 0]);
    expect([...new EscPosEncoder().beep().toBytes()]).toEqual([0x1b, 0x42, 2, 2]);
    expect([...new EscPosEncoder().beep(99, 0).toBytes()]).toEqual([0x1b, 0x42, 9, 1]);
    expect([...new EscPosEncoder().line("Hi").toBytes()]).toEqual([0x48, 0x69, 0x0a]);
  });

  it("status request constants are DLE EOT n", () => {
    expect([...DLE_EOT_STATUS.printer]).toEqual([0x10, 0x04, 1]);
    expect([...DLE_EOT_STATUS.offline]).toEqual([0x10, 0x04, 2]);
    expect([...DLE_EOT_STATUS.error]).toEqual([0x10, 0x04, 3]);
    expect([...DLE_EOT_STATUS.paper]).toEqual([0x10, 0x04, 4]);
  });

  it("raster header carries bytes per row and height little-endian, then the bitmap", () => {
    const bmp = { width: 576, height: 300, data: new Uint8Array(72 * 300) };
    const bytes = new EscPosEncoder().raster(bmp).toBytes();
    expect([...bytes.subarray(0, 8)]).toEqual([0x1d, 0x76, 0x30, 0, 72, 0, 300 & 0xff, 300 >> 8]);
    expect(bytes.length).toBe(8 + 72 * 300);
    expect(() => new EscPosEncoder().raster({ width: 8, height: 2, data: new Uint8Array(1) })).toThrow(RangeError);
  });

  it("single-byte text: ASCII and Latin-1 pass, the minus sign becomes a hyphen, CJK is refused", () => {
    expect(canEncodeSingleByte("Kopi C $1.80")).toBe(true);
    expect(canEncodeSingleByte("café −$1.60")).toBe(true);
    expect([...encodeSingleByte("−$1")]).toEqual([0x2d, 0x24, 0x31]);
    expect([...encodeSingleByte("é")]).toEqual([0xe9]);
    expect(canEncodeSingleByte("叻沙")).toBe(false);
    expect(() => new EscPosEncoder().text("叻沙")).toThrow(RangeError);
    const cjk = new EscPosEncoder({ cjk: true }).text("叻沙").toBytes();
    expect([...cjk]).toEqual([0x1c, 0x26, ...CJK_UTF8, 0x1c, 0x2e]);
  });
});

// ---------------------------------------------------------------------------
// Schemas

describe("schemas", () => {
  it("accept the fixtures", () => {
    expect(KitchenTicketSchema.parse(kitchenTicket)).toEqual(kitchenTicket);
    expect(BillDocumentSchema.safeParse(receiptExclusive).success).toBe(true);
    expect(BillDocumentSchema.safeParse(refundReceipt).success).toBe(true);
    expect(ServiceSlipSchema.safeParse(serviceSlip).success).toBe(true);
    expect(PrintJobPayloadSchema.safeParse({ template: "bill", data: prebill }).success).toBe(true);
    expect(PrinterProfileSchema.safeParse({ width: "58mm", code_page_cjk: true, cut: false }).success).toBe(true);
  });

  it("reject bad data", () => {
    expect(PrinterProfileSchema.safeParse({ width: "76mm", code_page_cjk: false, cut: true }).success).toBe(false);
    expect(KitchenTicketSchema.safeParse({ ...kitchenTicket, header: { ...dineInHeader, printed_at: "yesterday" } }).success).toBe(false);
    expect(KitchenTicketSchema.safeParse({ ...kitchenTicket, lines: [] }).success).toBe(false);
    expect(KitchenTicketSchema.parse(heldCoursedTicket)).toEqual(heldCoursedTicket);
    const counted = { ...heldCoursedTicket, held_courses: [{ name: "Mains", quantity: 2 }] };
    expect(KitchenTicketSchema.parse(counted)).toEqual(counted);
    expect(KitchenTicketSchema.safeParse({ ...heldCoursedTicket, held_courses: [{ name: "", quantity: 2 }] }).success).toBe(false);
    expect(KitchenTicketSchema.safeParse({ ...coursedTicket, lines: [{ quantity: 1, name: "Satay", modifiers: [], course: { course_no: 7, name: "Late" } }] }).success).toBe(false);
    expect(KitchenTicketSchema.safeParse({ ...coursedTicket, lines: [{ quantity: 1, name: "Satay", modifiers: [], course: { course_no: 1, name: "" } }] }).success).toBe(false);
    expect(BillDocumentSchema.safeParse({ ...receiptExclusive, totals: { ...receiptExclusive.totals, total: 52.66 } }).success).toBe(false);
    expect(PrintJobPayloadSchema.safeParse({ template: "label", data: {} }).success).toBe(false);
  });

  it("buildBillDocument keeps every line within the column width", () => {
    for (const width of WIDTHS) {
      const cols = COLUMNS[width];
      const doc = buildBillDocument(receiptExclusive, cols);
      for (const line of doc) if (line.kind === "text" && (line.align ?? "left") === "left") expect(displayWidth(line.text)).toBeLessThanOrEqual(cols);
    }
  });
});
