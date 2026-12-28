/**
 * Every action the register writes to the audit log. The server's audit writer takes only these, and the back office's
 * Changes page offers exactly these in its Action filter, so a new audited action shows up in the filter by itself.
 */
export const AUDIT_ACTIONS = [
  // Sign-in and setup
  "auth.sign_in", "auth.sign_in_locked", "auth.sign_out", "auth.accept_link", "auth.change_password", "setup.create", "merchant.bootstrap",
  // Organisation and staff
  "merchants.update_settings", "brands.create", "brands.update", "outlets.create", "outlets.update",
  "stations.create", "stations.update", "stations.pairing_code", "stations.pair", "stations.unpair",
  "staff.create", "staff.update", "staff.invite", "staff.reset_password", "staff.revoke_access", "staff.login_linked",
  "agent_identities.create", "agent_identities.update", "agent_identities.rotate_credential", "proposals.approve", "proposals.reject",
  "event_consumers.enable", "event_consumers.disable", "event_consumers.pause", "event_consumers.resume", "event_consumers.replay",
  // Menu and stock
  "products.create", "products.update", "products.set_pos_price", "products.bulk_price", "products.bulk_archive", "modifier_groups.create", "modifier_groups.update", "menus.create", "menus.update",
  "categories.create", "categories.update", "availability.create", "availability.update", "availability.delete", "layouts.create", "layouts.update",
  "imports.create", "imports.apply", "imports.applied", "stock.mark_sold_out", "stock.restore", "stock.set_daily_cap",
  // Pricing, tax and customers
  "pricing_rules.create_version", "pricing_rules.reorder", "pricing_rules.archive", "tax_classes.create", "tax_classes.update", "tax_rates.set", "tax_rates.delete",
  "customers.upsert", "customer_groups.create", "customer_groups.update", "customer_groups.set_members",
  // Floor, payment methods and channels
  "areas.create", "areas.update", "tables.create", "tables.update", "tables.rotate_qr_token", "tables.rotate_all_qr_tokens", "tables.qr_sheet", "decor.create", "decor.update",
  "tender_types.create", "tender_types.update", "void_reasons.create", "void_reasons.update", "channel_links.create", "channel_links.update", "payment_providers.configure",
  // Orders and money
  "orders.open", "orders.cancel", "orders.reopen", "orders.move_table", "orders.change_type", "lines.void", "lines.void_fired", "lines.add_open_price",
  "adjustments.apply_manual", "adjustments.remove", "payments.start", "payments.record", "payments.cancel", "payments.void", "refunds.create",
  "documents.issue_invoice", "rounds.accept", "rounds.reject", "overrides.grant", "shifts.open", "shifts.close", "business_days.close",
  // Printing and displays
  "printers.create", "printers.update", "relays.create", "relays.update", "relays.pairing_code", "relays.pair",
  "print_jobs.test", "print_jobs.reprint", "print_jobs.reroute", "display_destinations.create", "display_destinations.update",
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];
