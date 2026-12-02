import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildBillDocument, documentToText, type BillDocument } from "@sail/shared";
import { withTransaction } from "../src/db/client.js";
import { billDocumentFor } from "../src/services/checks.js";
import { renderInvoicePdf, type InvoiceDocument } from "../src/services/documents.js";
import { runQueuedImports } from "../src/services/importer.js";
import { pdfStrings } from "./pdf-strings.js";
import { bootWorld, orderHelpers, type Call, type World } from "./world.js";
import type { TestDb } from "./helpers.js";

/**
 * An outlet that is a legal company of its own has a legal name. Its tax invoice is issued under that name instead of
 * the merchant's, and its receipts, pre-bills and refund receipts print it with the registration numbers. Without one,
 * every document is as before: the invoice under the merchant's name, and no name line on a receipt.
 */
let db: TestDb;
let call: Call;
let w: World;
let h: ReturnType<typeof orderHelpers>;

const LEGAL = "Harbour Quay Pte. Ltd.";
type Outlet = { id: string; legal_name: string | null; business_registration_no: string | null };

beforeAll(async () => {
  ({ db, call, w } = await bootWorld());
  h = orderHelpers(call, w);
  const r = await call("PATCH", `/v1/outlets/${w.m.outletId}`, { token: w.m.admin.token, body: { business_registration_no: "201912345K", tax_registration_no: "M90312345X" } });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
});
afterAll(async () => {
  await db.drop();
});

const patch = (body: Record<string, unknown>, token = w.m.admin.token, id = w.m.outletId) => call<{ data: Outlet; code?: string; details?: Record<string, unknown> }>("PATCH", `/v1/outlets/${id}`, { token, body });
const stored = async (id: string) => (await db.sql<{ legal_name: string | null }[]>`select legal_name from outlets where id = ${id}`)[0]!.legal_name;
const audits = (id: string) => db.sql<{ action: string; details: Record<string, unknown> }[]>`select action, details from audit_log where target_kind = 'outlet' and target_id = ${id} order by occurred_at`;

/** A paid bill at the outlet, its tax invoice issued: the stored invoice, the PDF's strings, and the receipt as printed. */
async function invoicedBill() {
  const s = await h.paidOrder(w.pins.manager, [{ product_id: w.ids.laksa }]);
  const checkId = s.checks[0]!.id;
  const inv = await call<{ data: { invoice_no: string } }>("POST", `/v1/checks/${checkId}/invoice`, { token: w.pins.manager, body: {} });
  expect(inv.status, JSON.stringify(inv.body)).toBe(200);
  const [row] = await db.sql<{ invoice_document: InvoiceDocument }[]>`select invoice_document from checks where id = ${checkId}`;
  const invoice = row!.invoice_document;
  const receipt = await withTransaction(() => billDocumentFor(checkId, "receipt", { jobId: "j1" }));
  const prebill = await withTransaction(() => billDocumentFor(checkId, "prebill", { jobId: "j2" }));
  return { checkId, invoice, pdf: await pdfStrings(await renderInvoicePdf(invoice)), receipt, prebill };
}
const NEW_LEGAL = "Harbour Quay Holdings Pte. Ltd.";
/** The outlet is sold to another company: a new legal name and new registration numbers. */
const changeCompany = async () => expect((await patch({ legal_name: NEW_LEGAL, business_registration_no: "202299999Z", tax_registration_no: "M99999999Q" })).status).toBe(200);
const restoreCompany = async () => expect((await patch({ legal_name: LEGAL, business_registration_no: "201912345K", tax_registration_no: "M90312345X" })).status).toBe(200);
/** Who a tax document says sold: its name, the outlet's legal name, both registration numbers with their labels, and the address. */
const seller = (d: InvoiceDocument) => ({ merchant_name: d.invoice.merchant_name, outlet_address: d.invoice.outlet_address, legal_name: d.legal_name, business_registration: d.business_registration, tax_registration: d.tax_registration });
const thermal = (d: BillDocument) => documentToText(buildBillDocument(d, 48), 48).split("\n").map((l) => l.trim());

describe("an outlet's legal name: create, update, clear", () => {
  it("is stored trimmed on create, returned, carried by the event and audited", async () => {
    const r = await call<{ data: Outlet }>("POST", "/v1/outlets", { token: w.m.admin.token, body: { name: "Pier", brand_id: w.m.brandId, legal_name: `  ${LEGAL}  `, business_registration_no: "202012345A" } });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.data.legal_name).toBe(LEGAL);
    expect(await stored(r.body.data.id)).toBe(LEGAL);
    const [ev] = await db.sql<{ payload: Outlet }[]>`select payload from events where type = 'outlet.created' and aggregate_id = ${r.body.data.id}`;
    expect(ev!.payload.legal_name).toBe(LEGAL);
    expect(await audits(r.body.data.id)).toEqual([{ action: "outlets.create", details: { name: "Pier", legal_name: LEGAL } }]);
  });

  it("an outlet created without one has none, and lists with null", async () => {
    const r = await call<{ data: Outlet }>("POST", "/v1/outlets", { token: w.m.admin.token, body: { name: "Jetty", brand_id: w.m.brandId } });
    expect(r.status).toBe(201);
    expect(r.body.data.legal_name).toBeNull();
    const list = await call<{ data: Outlet[] }>("GET", "/v1/outlets", { token: w.m.admin.token });
    expect(list.body.data.find((o) => o.id === r.body.data.id)!.legal_name).toBeNull();
    expect(await audits(r.body.data.id)).toEqual([{ action: "outlets.create", details: { name: "Jetty" } }]);
  });

  it("is set and changed by an update, audited each time, and leaves the other fields alone", async () => {
    const r = await call<{ data: Outlet }>("POST", "/v1/outlets", { token: w.m.admin.token, body: { name: "Wharf", brand_id: w.m.brandId, business_registration_no: "202112345B" } });
    const id = r.body.data.id;
    const set = await patch({ legal_name: " Wharf Dining Pte. Ltd. " }, w.m.admin.token, id);
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    expect(set.body.data).toMatchObject({ legal_name: "Wharf Dining Pte. Ltd.", business_registration_no: "202112345B" });
    expect((await patch({ legal_name: "Wharf Holdings Pte. Ltd." }, w.m.admin.token, id)).body.data.legal_name).toBe("Wharf Holdings Pte. Ltd.");
    // A change of another field keeps the name.
    expect((await patch({ phone: "+6561230000" }, w.m.admin.token, id)).body.data.legal_name).toBe("Wharf Holdings Pte. Ltd.");
    const updates = (await audits(id)).filter((a) => a.action === "outlets.update").map((a) => a.details.legal_name);
    expect(updates).toEqual(["Wharf Dining Pte. Ltd.", "Wharf Holdings Pte. Ltd.", undefined]);
    const [ev] = await db.sql<{ payload: Record<string, unknown> }[]>`select payload from events where type = 'outlet.updated' and aggregate_id = ${id} order by seq limit 1`;
    expect(ev!.payload).toEqual({ legal_name: "Wharf Dining Pte. Ltd." });
  });

  it("is cleared by null or by an empty name, which is stored, sent and audited as null", async () => {
    const r = await call<{ data: Outlet }>("POST", "/v1/outlets", { token: w.m.admin.token, body: { name: "Dock", brand_id: w.m.brandId, legal_name: "Dock Co Ltd" } });
    const id = r.body.data.id;
    const empty = await patch({ legal_name: "   " }, w.m.admin.token, id);
    expect(empty.status, JSON.stringify(empty.body)).toBe(200);
    expect(empty.body.data.legal_name).toBeNull();
    expect(await stored(id)).toBeNull();
    const last = (await audits(id)).at(-1)!;
    expect(last).toEqual({ action: "outlets.update", details: { legal_name: null } });
    await patch({ legal_name: "Dock Co Ltd" }, w.m.admin.token, id);
    const cleared = await patch({ legal_name: null }, w.m.admin.token, id);
    expect(cleared.body.data.legal_name).toBeNull();
    expect(await stored(id)).toBeNull();
  });

  it("refuses a name longer than 200 characters, and changes nothing", async () => {
    const before = await stored(w.m.outletId);
    const r = await patch({ legal_name: "x".repeat(201) });
    expect(r.status).toBe(400);
    expect(await stored(w.m.outletId)).toBe(before);
    expect((await patch({ legal_name: "x".repeat(200) }, w.m.admin.token, w.m.outlet2Id)).status).toBe(200);
  });

  it("needs the role the other registration fields need: a manager and a cashier are refused, on create and update", async () => {
    for (const token of [w.m.manager.token, w.m.cashier.token]) {
      const up = await patch({ legal_name: "Not Allowed Ltd" }, token);
      expect(up.status).toBe(403);
      expect(up.body.details).toMatchObject({ required_role: "admin" });
      const create = await call("POST", "/v1/outlets", { token, body: { name: "Nope", brand_id: w.m.brandId, legal_name: "Not Allowed Ltd" } });
      expect(create.status).toBe(403);
    }
    expect(await stored(w.m.outletId)).not.toBe("Not Allowed Ltd");
    expect((await db.sql`select 1 from outlets where name = 'Nope'`).length).toBe(0);
  });
});

describe("documents of an outlet with and without a legal name", () => {
  it("without one, the tax invoice is under the merchant's name and receipts print no name line, as before", async () => {
    await patch({ legal_name: null });
    const { invoice, pdf, receipt, prebill } = await invoicedBill();
    expect(invoice.invoice.merchant_name).toBe("Alpha");
    // The seller is the first thing the PDF draws.
    expect(pdf[0]).toBe("Alpha");
    expect(pdf).not.toContain(LEGAL);
    for (const d of [receipt, prebill]) {
      expect(d.legal_name).toBeUndefined();
      const lines = thermal(d);
      // The registration numbers follow the outlet's own lines, with no name before them.
      const reg = lines.indexOf("UEN 201912345K");
      expect(reg).toBeGreaterThan(0);
      expect(lines[reg - 1]).not.toBe(LEGAL);
      expect(lines.join("\n")).not.toContain("Pte. Ltd.");
    }
  });

  it("with one, the tax invoice is issued under it, and the receipt, pre-bill and refund receipt print it with the registration numbers", async () => {
    expect((await patch({ legal_name: LEGAL })).status).toBe(200);
    const { checkId, invoice, pdf, receipt, prebill } = await invoicedBill();
    expect(invoice.invoice.merchant_name).toBe(LEGAL);
    expect(pdf[0]).toBe(LEGAL);
    expect(pdf).not.toContain("Alpha");
    // The brand and outlet names on the documents are unchanged.
    expect(invoice.header).toMatchObject({ brand_name: receipt.header.brand_name, outlet_name: receipt.header.outlet_name });
    expect(pdf).toContain(receipt.header.outlet_name);
    for (const d of [receipt, prebill]) {
      expect(d.legal_name).toBe(LEGAL);
      const lines = thermal(d);
      const name = lines.indexOf(LEGAL);
      expect(name).toBeGreaterThan(0);
      expect(lines.slice(name + 1, name + 3)).toEqual(["UEN 201912345K", "GST Reg No M90312345X"]);
    }

    // The outlet changes hands between the invoice and the refund: a new company name and new registration numbers.
    await changeCompany();
    // A refund receipt prints the outlet as it is now.
    const refundId = randomUUID();
    const refund = await call("POST", `/v1/checks/${checkId}/refunds`, { token: w.pins.manager, body: { refund_id: refundId, request: { kind: "full" }, reason: "returned", print: false } });
    expect(refund.status, JSON.stringify(refund.body)).toBe(201);
    const [row] = await db.sql<{ receipt_document: BillDocument; credit_note_document: InvoiceDocument | null }[]>`select receipt_document, credit_note_document from refunds where id = ${refundId}`;
    expect(row!.receipt_document.legal_name).toBe(NEW_LEGAL);
    expect(thermal(row!.receipt_document)).toContain(NEW_LEGAL);
    // The credit note against the invoice is under the invoice's seller, whole: name, registration numbers and address.
    expect(seller(row!.credit_note_document!)).toEqual(seller(invoice));
    expect(seller(invoice)).toMatchObject({ merchant_name: LEGAL, legal_name: LEGAL, business_registration: { value: "201912345K" }, tax_registration: { value: "M90312345X" } });
    const cnPdf = await pdfStrings(await renderInvoicePdf(row!.credit_note_document!, "CREDIT NOTE"));
    expect(cnPdf[0]).toBe(LEGAL);
    expect(cnPdf).toEqual(expect.arrayContaining(["UEN 201912345K", "GST Reg No M90312345X"]));
    expect(cnPdf.join("\n")).not.toMatch(/Quay Holdings|202299999Z|M99999999Q/);
    await restoreCompany();
  });

  it("a credit note issued with an invoice for a refund made before it carries the invoice's seller, not the refund receipt's", async () => {
    await patch({ legal_name: LEGAL });
    const s = await h.paidOrder(w.pins.manager, [{ product_id: w.ids.laksa }]);
    const checkId = s.checks[0]!.id;
    const refundId = randomUUID();
    const refund = await call("POST", `/v1/checks/${checkId}/refunds`, { token: w.pins.manager, body: { refund_id: refundId, request: { kind: "full" }, reason: "returned", print: false } });
    expect(refund.status, JSON.stringify(refund.body)).toBe(201);
    await changeCompany();
    const inv = await call("POST", `/v1/checks/${checkId}/invoice`, { token: w.pins.manager, body: {} });
    expect(inv.status, JSON.stringify(inv.body)).toBe(200);
    const [c] = await db.sql<{ invoice_document: InvoiceDocument }[]>`select invoice_document from checks where id = ${checkId}`;
    const [row] = await db.sql<{ receipt_document: BillDocument; credit_note_document: InvoiceDocument | null }[]>`select receipt_document, credit_note_document from refunds where id = ${refundId}`;
    // The refund receipt was printed under the company of its day; the invoice, issued now, under the new one.
    expect(row!.receipt_document.legal_name).toBe(LEGAL);
    expect(seller(c!.invoice_document)).toMatchObject({ merchant_name: NEW_LEGAL, legal_name: NEW_LEGAL, business_registration: { value: "202299999Z" }, tax_registration: { value: "M99999999Q" } });
    expect(seller(row!.credit_note_document!)).toEqual(seller(c!.invoice_document));
    await restoreCompany();
  });

  it("an invoice issued before the name was set keeps the seller it was issued under", async () => {
    await patch({ legal_name: null });
    const { checkId } = await invoicedBill();
    await patch({ legal_name: LEGAL });
    const again = await call<{ data: { reused: boolean } }>("POST", `/v1/checks/${checkId}/invoice`, { token: w.pins.manager, body: {} });
    expect(again.body.data.reused).toBe(true);
    const [row] = await db.sql<{ invoice_document: InvoiceDocument }[]>`select invoice_document from checks where id = ${checkId}`;
    expect(row!.invoice_document.invoice.merchant_name).toBe("Alpha");
  });
});

describe("the importer's outlets file", () => {
  type Job = { id: string; status: string; error: string | null; report: { entities: Record<string, { creates: number; updates: number; unchanged: number; rejected: { reason: string }[] }> } | null };
  const run = async (columns: Record<string, string>, csv: string) => {
    const r = await call<{ data: Job }>("POST", "/v1/imports", { token: w.m.admin.token, body: { mapping: { files: [{ name: "outlets.csv", entity: "outlets", columns }] }, files: { "outlets.csv": csv }, dry_run: false } });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    await runQueuedImports();
    const j = (await call<{ data: Job }>("GET", `/v1/imports/${r.body.data.id}`, { token: w.m.admin.token })).body.data;
    expect(j.status, j.error ?? "").toBe("applied");
    return j.report!.entities.outlets!;
  };
  const byLegacy = async (lid: string) => (await db.sql<{ legal_name: string | null }[]>`select legal_name from outlets where merchant_id = ${w.m.merchantId} and legacy_id = ${lid}`)[0]?.legal_name;

  it("a legal_name column sets the name on create and on update, and a blank cell clears it", async () => {
    const cols = { legacy_id: "ID", name: "Name", legal_name: "Company" };
    expect(await run(cols, `ID,Name,Company\nIMP1,Imported,  Imported Foods Pte. Ltd.  \nIMP2,Second,\n`)).toMatchObject({ creates: 2, rejected: [] });
    expect(await byLegacy("IMP1")).toBe("Imported Foods Pte. Ltd.");
    expect(await byLegacy("IMP2")).toBeNull();
    expect(await run(cols, `ID,Name,Company\nIMP1,Imported,Imported Holdings Pte. Ltd.\nIMP2,Second,Second Ltd\n`)).toMatchObject({ creates: 0, updates: 2, rejected: [] });
    expect([await byLegacy("IMP1"), await byLegacy("IMP2")]).toEqual(["Imported Holdings Pte. Ltd.", "Second Ltd"]);
    expect(await run(cols, `ID,Name,Company\nIMP1,Imported,\nIMP2,Second,Second Ltd\n`)).toMatchObject({ updates: 1, unchanged: 1, rejected: [] });
    expect(await byLegacy("IMP1")).toBeNull();
  });

  it("a file without the column leaves the stored name alone", async () => {
    await run({ legacy_id: "ID", name: "Name", legal_name: "Company" }, `ID,Name,Company\nIMP3,Third,Third Co Ltd\n`);
    expect(await run({ legacy_id: "ID", name: "Name" }, `ID,Name\nIMP3,Third renamed\n`)).toMatchObject({ updates: 1, rejected: [] });
    expect(await byLegacy("IMP3")).toBe("Third Co Ltd");
    const [o] = await db.sql<{ name: string }[]>`select name from outlets where merchant_id = ${w.m.merchantId} and legacy_id = 'IMP3'`;
    expect(o!.name).toBe("Third renamed");
  });

  it("refuses a row whose legal name is longer than 200 characters", async () => {
    const r = await run({ legacy_id: "ID", name: "Name", legal_name: "Company" }, `ID,Name,Company\nIMP4,Fourth,${"y".repeat(201)}\n`);
    expect(r.creates).toBe(0);
    expect(r.rejected[0]!.reason).toMatch(/legal_name is longer than 200 characters/);
  });
});
