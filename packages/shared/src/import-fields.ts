/** An import field's name in words where it is not simply its code with spaces. An ID that another system gave is that old system's. */
const LABEL: Record<string, string> = {
  legacy_id: "Old system ID",
  sail_id: "Sail ID",
  sku: "SKU",
  pin: "PIN",
  x: "Left",
  y: "Top",
  w: "Width",
  h: "Height",
  sort: "Order",
  accent_color: "Accent colour",
  business_registration_no: "Business registration number",
  tax_registration_no: "Tax registration number",
  has_deposit: "Container deposit",
  min_select: "Minimum choices",
  max_select: "Maximum choices",
  max_per_modifier: "Maximum of each option",
  is_default: "Chosen by default",
  group_sort: "Group order",
  group_legacy_id: "Option group's old system ID",
  child_group_legacy_id: "Follow-up options' old system ID",
  outlet_legacy_ids: "Outlets' old system IDs",
  product_sku: "Product's SKU",
  parent_product_sku: "Parent product's SKU",
  is_cash: "Cash",
  is_terminal: "Card terminal",
  for_refunds: "For refunds",
  marketing_consent: "Marketing",
  price_dine_in: "Dine-in price",
  price_takeaway: "Takeaway price",
  price_pickup: "Pickup price",
  price_delivery: "Delivery price",
};

/** An import field in words: "brand_legacy_id" is "Brand's old system ID". The files keep the codes as their headers. */
export function importFieldLabel(name: string): string {
  if (LABEL[name]) return LABEL[name];
  const words = name.replace(/_legacy_id$/, "").replaceAll("_", " ");
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}${name.endsWith("_legacy_id") ? "'s old system ID" : ""}`;
}

/** The same inside a sentence: "old system ID", "dine-in price", "SKU". */
export function importFieldInText(name: string): string {
  const label = importFieldLabel(name);
  return /^[A-Z][a-z]/.test(label) ? label.charAt(0).toLowerCase() + label.slice(1) : label;
}
