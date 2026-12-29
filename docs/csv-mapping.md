# CSV import

The importer (`packages/server/src/services/importer.ts`) loads data exported from another system as CSV. It is one-way and safe to re-run. Each import job carries a **mapping** from Sail's field names (below) to the columns in your files, so a new export format needs no code change.

## How an import runs

1. An Admin uploads one or more CSV files with a mapping (`POST /v1/imports`, `dry_run: true`). Each file names its **entity** and maps Sail field → their column name. Missing fields can take a `defaults` value.
2. The worker runs the job: files are processed in dependency order (brands → outlets → categories → products → modifier groups → modifier options → menus → sections → items → areas → tables → tender types → void reasons → staff → customers → layouts). Rows are matched by **`legacy_id`** (or **SKU** for products, **mobile** for customers) and classified as *create*, *update*, *unchanged* or *rejected (with a reason)*. A reason names fields in words, as the back office does: `legacy_id` is "old system ID", `sku` is "SKU". A dry run rolls everything back and stores the report.
3. The Admin reviews the report (counts per entity, every rejected row with its reason and data, and `renamed_products`: every row that would update a product whose name differs from the row's, with its file, the old and the new name; the back office asks for one tick to confirm these before Apply) in the back office or via `GET /v1/imports/{id}`, fixes the export or mapping, and re-runs. When satisfied, `POST /v1/imports/{id}/apply` queues the same files for real. The apply works the renames out again on the data as it is then: if it would rename any product and the request did not send `confirm_renames: true` (the tick), the whole apply is refused, nothing is changed, the job's error lists the renames, and its `refused_renames` holds all of them (`file`, `row`, `old_name`, `new_name`). With the tick, the apply may make only the renames that dry run listed: one it did not list (a product changed since) refuses the whole apply the same way, listing the new renames, and a dry run is run again. An import queued with `dry_run: false` takes `confirm_renames` the same way.
4. Re-running an unchanged export produces zero creates and updates (every row counts as `unchanged`, one that archives a product already archived too), except that a product row with no key named as a product already there is refused (see below). Re-running after an edit updates only the changed rows.

**What an update changes.** When a row matches a record already there, a column the file does not have (not mapped, or mapped to a header the file lacks, with no `defaults` value) leaves that field as stored. A column the file has with a blank cell clears the field or sets its default (for example no description, no tags, not archived, no parent, no email, 4 seats, every outlet), as it does when a row creates a record.

An import does not move an outlet to another brand, a menu to another brand, a section to another menu, or an area or a table to another outlet: the row is refused with the reason. For staff rows: an Admin cannot lower their own role (as on the Team page), a row that would leave the business with no active Admin is refused, and, as on the Team page, deactivating someone ends their back-office sessions and sign-in links and a new PIN clears failed PIN attempts. A dry run does not check a PIN against anyone's: the applied import refuses a PIN someone else uses. An applied import writes one entry in the audit log with its counts and the ids it updated (up to 100 per entity, with the total). It writes no entry or event per record: an outlet whose `legal_name` (or any other field) an import changes gets no `outlet.updated` event and no `outlets.update` audit entry with the new value, only its id in the import's entry.

Values: prices are in the merchant's currency with its own decimals and `.` as the decimal mark (`16.00` EUR, `1600` JPY, `1.600` KWD); a currency symbol is ignored, `,` may only group thousands, and `1600c` is already in minor units. A price cell that is not an amount (`0,50`, `abc`) or is above the register's largest amount refuses its row with the reason in the report; a blank `price_override` means the modifier product's own price. CSV files are a machine format, so they use `.` and Latin digits whatever the merchant's locale; amounts typed by people go through `parseAmount` (pricing-semantics §8). Booleans accept `1/true/yes/y`. Lists (tags, allergens, outlet IDs) are separated by `;` or `|`. References use the referenced row's `legacy_id` (or SKU for products).

## Fields by entity

| Entity | Required | Optional | Matched by |
|-|-|-|-|
| `brands` | `name` | `legacy_id`, `accent_color` (hex) | `legacy_id`, else `name` |
| `outlets` | `name`; `brand_legacy_id` when the merchant has more than one brand | `legacy_id`, `brand_legacy_id` (a legacy id, Sail id or name; without it the outlet takes the merchant's only brand; an outlet already there keeps its brand), `address`, `phone`, `legal_name` (the registered company name, when the outlet is its own company; at most 200 characters), `business_registration_no`, `tax_registration_no`, `business_day_cutoff` (HH:MM) | `legacy_id`, else `name` |
| `categories` | `name` | `legacy_id`, `parent_legacy_id` (parents must appear first), `sort` | `legacy_id`, else `name` |
| `products` | `name`, `price` | `kind` (`product`/`component`), `description`, `category_legacy_id`, `brand_legacy_id`, `tags`, `allergens` (codes or names from the shared allergen list, any case, such as `gluten;tree_nuts` or `Gluten\|Tree nuts`; a value not in the list refuses the row; a blank cell clears them), `has_deposit`, `tax_class` (a tax class name; blank is the merchant's default), `open_price`, `kitchen_name`, `course` (the default course: a course name or its number from Settings > Business; blank is no course), `archived`, `price_dine_in`, `price_takeaway`, `price_pickup`, `price_delivery` (a blank cell in a mapped column removes that order type's price) | `sail_id` if it is one of the merchant's products, else `legacy_id` if given, else `sku`; a row with none of the three always creates a new product (see below) |
| `modifier_groups` | `name` | `legacy_id`, `min_select`, `max_select`, `max_per_modifier` | `legacy_id`, else `name` |
| `modifier_options` | `group_legacy_id`, and `product_legacy_id` or `product_sku` | `price_override`, `child_group_legacy_id` (2 levels max), `is_default`, `sort`, `parent_product_legacy_id`/`parent_product_sku` + `group_sort` (attaches the group to that product) | group + product |
| `menus` | `name`, `brand_legacy_id` (or `options.brand_legacy_id`) | `legacy_id` | `legacy_id`, else `name` |
| `menu_sections` | `name`, `menu_legacy_id` | `legacy_id`, `parent_legacy_id` (one level: never under itself or a sub-section), `sort` | `legacy_id`, else `menu/name` |
| `menu_items` | `section_legacy_id`, and `product_legacy_id` or `product_sku` | `sort` | section + product |
| `areas` | `name`, `outlet_legacy_id` (or `options.outlet_legacy_id`) | `legacy_id`, `sort` | `legacy_id`, else `outlet/name` |
| `tables` | `name`, `area_legacy_id` | `legacy_id`, `seats`, `shape` (`rect`/`round`/`square`), `x`, `y`, `w`, `h` | `legacy_id`, else `area/name` |
| `tender_types` | `name` | `legacy_id`, `is_cash`, `opens_drawer`, `is_terminal`, `sort` | `legacy_id`, else `name` |
| `void_reasons` | `name` | `legacy_id`, `for_refunds`, `sort` | `legacy_id`, else `name` |
| `staff` | `name`, `role` (server/cashier/manager/finance/admin) | `legacy_id`, `email`, `pin` (6 digits), `outlet_legacy_ids`, `active` | `legacy_id`, else `email`, else `name` |
| `customers` | `name`, and `mobile` or `legacy_id` | `email`, `marketing_consent` | `legacy_id` if given, else `mobile` |
| `layouts` | `label` or `folder`, `brand_legacy_id`; one row per tile | `layout_legacy_id`, `layout_name`, `page`, `folder`, `product_legacy_id`/`product_sku`, `colour` (name or hex, mapped to the 12 tile colours), `access_level` | `layout_legacy_id` |

## Encoding and names

- Files are UTF-8. The back office refuses a file in another encoding rather than read it with replacement characters, and the server refuses a file that holds one (U+FFFD), naming the first rows that have it: save it from the spreadsheet as **CSV UTF-8**, or fix those rows when the character was already in the data. A byte-order mark is fine.
- Headers map to fields by name ignoring case, accents, spaces and punctuation (`Name`, `NAME` and `Námé` all map to `name`; `Category ID` maps to `category_legacy_id`).
- Every cell is read in Unicode NFC, so an accent written as a separate mark matches the same name or key typed as one character. Names are stored in NFC. Legacy ids and SKUs already stored match in either form and are kept as stored.
- Sail's export and the templates on the import page start with a UTF-8 byte-order mark, so a spreadsheet app opens accented and Chinese names as written.

## Rules for deep or messy exports

- A product row with no `sku`, `legacy_id` or `sail_id` creates a new product with a SKU made up as the register makes one (after the merchant's highest numeric SKU of up to 6 digits, skipping any SKU the file gives). The report's warnings say how many rows create a product this way. Two such rows with the same name (in any case) are both refused: give each a SKU. A row named as a product already there (not archived; case, spaces around the name and the Unicode form aside) is refused with that product's SKU: add it to the row to update the product. So running the same file again refuses those rows instead of making copies.

- Modifier groups nested deeper than two levels are rejected with a reason; the row is listed for manual re-keying (the database also refuses depth > 2).
- Legacy tile colours are mapped to the nearest of the 12 curated colours; `options.tile_colour_map` overrides the mapping per legacy value.
- A product that exists in the export under the same SKU twice: the second row updates the first (last wins).
- Sail's own **Export products CSV** (Menu, top right) writes this format, so it re-imports with no edits as "0 changes": `sail_id` is the product's own id (the key for a product with no SKU or legacy id), a category or brand without a legacy id is written by its name (the importer looks a name up when no legacy id matches, and refuses a name two records share), and the per-order-type prices are included.
- Products referenced by menu items or modifier options but missing from the products file are rejected rows on the referencing file, never silently created.
- Product photos are not part of an import or the products export: the CSV has no photo column, an import leaves a product's photo as it is, and photos are added on the product form (Menu › Products).
