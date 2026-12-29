import assert from "node:assert/strict";
import { test } from "node:test";
import { importFieldLabel } from "@sail/shared";
import { autoMap, decodeUtf8, FIELDS, needLabel, requirements, templateCsv, unmapped } from "./import-fields";

test("a header with accents maps to the field its unaccented form names", () => {
  assert.deepEqual(autoMap(FIELDS.products, ["Námé", "Prïce", "SKÚ"]), { name: "Námé", price: "Prïce", sku: "SKÚ" });
  // Decomposed accents too.
  assert.deepEqual(autoMap(FIELDS.products, ["Na\u0301me"]), { name: "Na\u0301me" });
});

test("a products file needs only name and price; a customers file needs mobile or legacy_id", () => {
  assert.deepEqual(requirements(FIELDS.products), ["name", "price"]);
  assert.deepEqual(unmapped(FIELDS.products, { name: "Item", price: "Cost" }), []);
  assert.deepEqual(requirements(FIELDS.customers), ["name", "mobile or legacy_id"]);
  assert.deepEqual(unmapped(FIELDS.customers, { name: "Name" }), ["mobile or legacy_id"]);
  assert.deepEqual(unmapped(FIELDS.customers, { name: "Name", legacy_id: "ID" }), []);
  assert.deepEqual(unmapped(FIELDS.customers, { mobile: "Phone" }), ["name"]);
});

test("a template is the entity's header row, UTF-8 with a byte-order mark", () => {
  const csv = templateCsv(FIELDS.brands);
  assert.equal(csv, "\uFEFFname,legacy_id,accent_color\r\n");
  const bytes = new TextEncoder().encode(csv);
  assert.deepEqual([...bytes.slice(0, 3)], [0xef, 0xbb, 0xbf]);
});

test("a file is read only when it is UTF-8", () => {
  assert.equal(decodeUtf8(new TextEncoder().encode("name\nCrème brûlée\n牛肉麵\n").buffer as ArrayBuffer), "name\nCrème brûlée\n牛肉麵\n");
  // "Crème" saved as Latin-1 (Windows-1252): è is the single byte 0xE8.
  assert.equal(decodeUtf8(new Uint8Array([0x6e, 0x61, 0x6d, 0x65, 0x0a, 0x43, 0x72, 0xe8, 0x6d, 0x65, 0x0a]).buffer), null);
});

test("a products file offers allergens after tags, in the template and by auto-mapping, with a format note", () => {
  const names = FIELDS.products.map((f) => f.name);
  assert.equal(names.indexOf("allergens"), names.indexOf("tags") + 1);
  assert.match(FIELDS.products.find((f) => f.name === "allergens")!.hint!, /gluten;milk/);
  assert.ok(templateCsv(FIELDS.products).includes(",tags,allergens,"));
  assert.equal(autoMap(FIELDS.products, ["Allergens"]).allergens, "Allergens");
});

test("fields are said in words, and a file whose headers are those words maps by itself", () => {
  assert.equal(importFieldLabel("legacy_id"), "Old system ID");
  assert.equal(importFieldLabel("brand_legacy_id"), "Brand's old system ID");
  assert.equal(importFieldLabel("tax_class"), "Tax class");
  assert.equal(needLabel("mobile or legacy_id"), "Mobile or old system ID");
  assert.equal(autoMap(FIELDS.products, ["Old system ID"])["legacy_id"], "Old system ID");
  for (const fields of Object.values(FIELDS)) {
    const labels = fields.map((f) => importFieldLabel(f.name));
    assert.equal(new Set(labels).size, labels.length, "no two fields of one file share a label");
    for (const l of labels) assert.doesNotMatch(l, /_|legacy/);
  }
});

test("a header as general as Order, Left or Cash is not taken for a field, nor is a value the file was never meant to save", () => {
  assert.deepEqual(autoMap(FIELDS.tables, ["Name", "Left", "Top", "Width", "Height"]), { name: "Name" });
  assert.deepEqual(autoMap(FIELDS.tender_types, ["Name", "Cash", "Order"]), { name: "Name" });
  assert.deepEqual(autoMap(FIELDS.customers, ["Name", "Marketing"]), { name: "Name" });
  // The field's own code still maps, and so does a label that says what it is.
  assert.deepEqual(autoMap(FIELDS.tables, ["Name", "x", "SORT"]), { name: "Name", x: "x" });
  assert.equal(autoMap(FIELDS.products, ["Dine-in price"]).price_dine_in, "Dine-in price");
});
