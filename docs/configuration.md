# Configuration

Nothing in Sail's logic assumes a country. Tax, currency, locale, cash handling and time are merchant settings, filled from a region preset when the merchant is created and editable afterwards. This page lists the settings and how they interact. The pricing rules behind them are in [pricing-semantics.md](pricing-semantics.md).

## Merchant settings

Read with `GET /v1/merchant` (`data.settings`), change with `PATCH /v1/merchant/settings` (Admin), or in the back office under Settings > Business. Amounts are in minor units of the currency.

| Setting | Meaning |
|-|-|
| `currency` | ISO 4217 code. Fixed once the merchant exists, because every stored amount is in its minor units. |
| `currency_exponent` | Read only: decimals of the minor unit (JPY 0, EUR 2, KWD 3). |
| `locale` | BCP 47 tag used to format money, dates and times (`en-US`, `de-DE`). |
| `timezone` | IANA zone. Required; there is no default. |
| `business_day_cutoff` | `HH:MM` local time at which the business day rolls over (default `04:00`). An outlet can override it. |
| `tax_mode` | `inclusive` or `exclusive` prices, for the whole merchant. |
| `tax_rounding` | `per_line` or `per_rate` (see below). |
| `cash_rounding_increment` | Null for off, or 1, 2 or 5 times a power of ten minor units (5 = CHF 0.05, 100 = SEK 1). |
| `cash_denominations` | Notes and coins the POS cash counter offers, largest first. Empty means the counter takes a total only. |
| `cash_variance_threshold` | Closing a shift more than this far out needs a reason. |
| `business_registration_label`, `tax_registration_label` | Printed before each outlet's `business_registration_no` and `tax_registration_no` on receipts and invoices. An outlet that is a legal company of its own also sets its `legal_name` (Settings > Outlets, Legal name): its tax invoice and credit notes are issued under that name instead of the merchant's, and its receipts, pre-bills and refund receipts print it just above the registration numbers. Without one, the invoice carries the merchant's name and receipts print no name line, as before. Brand and outlet names on documents are unchanged. A long name wraps on the invoice PDF; a character the PDF's fonts lack (Arabic) prints there as "?", as other PDF text does. Documents built when printed (a reprinted receipt, a pre-bill, a refund receipt) show the outlet's current legal name; documents stored when issued (a tax invoice, a credit note, a digital receipt) keep the one they were issued with. A credit note takes its whole seller (name, address, both registration numbers and their labels) from the invoice it credits. |
| `receipt_footer`, `receipt_show_outlet_phone` | Receipt text. |
| `busy_mode_threshold` | Open orders above which the POS switches to its busy layout. |
| `kitchen_warn_minutes`, `kitchen_late_minutes` | Kitchen display: a ticket's elapsed time turns amber after the first and red after the second (defaults 8 and 15; the second must be higher, at most 240). |

## Kitchen display

Kitchen screens are set up in two places. On Printing > Printers, under Kitchen displays, add a **display destination** and give it routing the way you would a kitchen printer: include and exclude tags, order types and sources, or mark it the default to take every item no other destination matched. A destination with no tags takes everything. On Settings > Stations, add a station of kind **Kitchen display**, tick the destinations it shows, and pair a device to it: open `/kds` on the device and enter the code from Pair a device. A display needs no PIN, and several displays can show the same destination. Printers keep printing whether or not a display exists; to run a kitchen on screens only, add no kitchen printer.

The elapsed-time colours come from `kitchen_warn_minutes` and `kitchen_late_minutes` in the merchant settings (API only for now: `PATCH /v1/merchant/settings`).

## Customer display

A customer display is a screen facing the customer that shows the order as the cashier keys it in. It can be a tablet of its own, or a second monitor on a computer that runs the POS in one window and the display in another; a tablet's own screen mirrored to a monitor shows the POS, not the display.

On Settings > Stations, add a station of kind **Customer display** and choose:

- **Shows the order on**: the POS station at that counter. Add one customer display for each counter.
- **Between customers**: the logo and a welcome alone, or with the menu one of the outlet's channels sells. Items outside their hours are left out, and sold-out ones are marked.
- **Code to scan** (optional): a payment method and an image of its payment QR code. The customer sees the image, with the amount, while the cashier has that method chosen on Pay. The image is fixed, so the customer types the amount; use a code that does not carry one, and check that it is your own before you save it. Activity records each image set or removed with a short fingerprint, so a code swapped for another can be told from the same one saved again. The register does not know whether a payment by such a code arrived: the cashier confirms it as before.

Then pair the screen: open `/customer` on it and enter the code from Pair a device. The logo and the colours are the brand's, from Settings > Brands: the accent fills the panel with the total, and the background is the page. Without them the panel is black on a light page, under the brand's name.

## Courses

Courses let a dine-in table get its food in stages: the starters now, the mains when the table is ready for them. They are off until you name them, and with no names nothing changes on any screen, ticket or print.

**Turning them on.** In Settings > Business, under Courses, add up to 6 names in the order they are served (for example Starters, Mains, Desserts) and save. You can rename a course or add one at the end at any time. Only the last course can be removed, and not while it is on unsent items of an open table; there is no reordering, because a course is its place in the list. Remove every name to turn courses off. API: `course_names` in `PATCH /v1/merchant/settings`.

**Defaults on products and sections.** Once courses are on, Menu > Products and Menus & sections each have a course choice. A new item takes its product's course, else its menu section's (a sub-section with none takes its parent's), else no course. Items with no course, such as drinks, go out with whatever is sent next. The products import takes a `course` column with a course name or number.

**What the cashier sees.** On a dine-in order the POS groups the items under a header per course, with items in no course first. Each header shows where the course is (Not sent, Held, Sent, Late or Ready), its own Send (held items in the course go too), and a ⋯ menu: Send and hold the rest (send this course now and keep the later ones back) and Hold. Tap an item before it is sent to move it to another course. An item added to a held course, or moved into one, is held with it until that course is sent. Fire on a held item, or Fire all on the Held group, sends held items to the kitchen at once. The order's own Send still sends everything waiting. Removing the last item still to send settles the table: paid in full, the order closes; with every kitchen display ticket bumped, it reads Ready. A course reads Late when one of its tickets has been on the kitchen display longer than `kitchen_late_minutes`, and the Floor lists the table in Now. A change to `kitchen_late_minutes` reaches the POS as soon as it is saved. Takeaway and delivery orders have no courses.

**What the kitchen sees.** A kitchen display ticket lists its items under a heading per course, and the table's newest ticket says what is still to come: "Held: Mains 1 · Desserts 1". A printed kitchen ticket uses `-- Mains --` headings and ends with `Held: Mains, Desserts`. Nothing is printed or shown for a course until it is sent. A bar display or printer only hears of held items it would make.

**What the guest sees.** Guests cannot choose a course: their items take the defaults. When staff accept a QR order with "Accept, send Starters, hold the rest", the guest's held items read Accepted, and the order reads Done only once all of it has been sent and made. On a QR link that sends orders straight to the kitchen, without staff accepting them, there is no course pacing: a round sent at once goes out whole, even into a course staff are holding. When staff accept the order instead, an item for a course they are holding at that table waits with that course.

## Region presets

A preset is plain data in `packages/shared/src/presets.ts`. The engine and the server never branch on which one was picked. It sets the currency, locale, a suggested time zone, tax mode and rounding, tax classes and rates, an optional service charge and deposit rule, the manual discount presets, tenders, cash denominations, the variance threshold and the registration labels.

| Key | Currency, locale | Tax | Extras |
|-|-|-|-|
| `sg` | SGD, en-SG | GST 9%, exclusive, per line | 10% dine-in service charge taxed at GST, 10-cent container deposit, PayNow tender |
| `us` | USD, en-US | State 4% + local 4.5%, exclusive, per rate; an exempt grocery class | |
| `eu-vat` | EUR, en-IE | VAT 20% standard and 10% reduced, inclusive, per rate; an exempt class | |
| `jp` | JPY, ja-JP | Consumption tax 10%, 8% for takeaway, pickup and delivery food, inclusive, per rate | |
| `blank` | You choose | One untaxed class | Cash tender only |

The rates in `us` and `eu-vat` are examples, not the law of any one state or country. Check them against your own before you trade.

Receipts and kitchen tickets print any script the presets need. On a printer without a CJK code page, a line with text outside Latin-1 (Japanese, Chinese, Korean, Greek, Cyrillic, Polish or Czech letters, Arabic, Hebrew) is printed as an image drawn with a bundled font; turn on **CJK code page** for a printer that has one to send Japanese or Chinese as text instead. With it on, every line outside Latin-1 is sent as UTF-8 text, so turn it on only for printers whose code page covers every script you print. Thai, Devanagari and other scripts that stack marks on a letter are not supported yet: their marks print beside the letter.

The preset is chosen when the merchant is created (in first-run setup, or `bootstrap --preset=<key>`; see [self-hosting.md](self-hosting.md#sign-in)). In `bootstrap`, `--time-zone` is always required (a preset only suggests one); `--currency` and `--locale` override the preset, and `blank` needs both.

**Adding a preset.** Add the key to `REGION_PRESET_KEYS` and an entry to `REGION_PRESETS` in `packages/shared/src/presets.ts`; nothing else lists presets (the API publishes the key as a plain string, and the back office and `bootstrap` read the list from `presets.ts`), so `openapi:check` and the generated client types are unaffected, which `packages/server/test/add-preset.test.ts` checks with a throwaway preset. Then run `pnpm --filter @sail/shared test`: `presets.test.ts` checks every preset: unique class codes, a default class and fee classes that exist, a known currency, denominations largest first and divisible by the rounding increment, and seed rules that parse. If the tax regime rounds or groups tax in a way no reference case covers, add cases under `packages/shared/src/pricing/reference`.

## Tax classes and rates

A **tax class** is what a product, open item or fee is ("Standard rate", "Alcohol", "Exempt"). One class per merchant is the default; a product with no class uses it. A **rate** gives the tax for a class, either everywhere (the class's default rate, which cannot be removed), at one outlet, for one order type, or both. The most specific match wins: outlet and order type, then outlet, then order type, then the default. A rate is a list of **components**, each `{ name, bps }`. The name is printed exactly as written, so it carries the rate ("VAT 20%", "State sales tax"). An empty list is exempt (nothing printed); a component at 0 bps is zero-rated (printed as 0).

Manage them in the back office under Settings > Tax classes, or through the API (Admin):

| Operation | Request |
|-|-|
| `tax_classes.list` | `GET /v1/tax-classes` |
| `tax_classes.create` | `POST /v1/tax-classes` `{ name, components, is_default? }` |
| `tax_classes.update` | `PATCH /v1/tax-classes/{id}` `{ name?, is_default?, archived? }` |
| `tax_rates.set` | `PUT /v1/tax-classes/{id}/rates` `{ outlet_id, order_type, components }` |
| `tax_rates.delete` | `DELETE /v1/tax-classes/{id}/rates/{rate_id}` |

An order stores the tax mode, rounding and rates that apply at its outlet when it opens, so a rate change never re-prices an open order.

**Rounding.** `per_line` rounds each line's tax and adds them up. `per_rate` groups the order's amounts by rate, rounds each component's tax once on the group's total (so every printed row is its rate times its taxable amount), then spreads each component across the lines. Most VAT and consumption-tax invoices round per rate; `per_line` exists because some receipts have always been printed that way. The two can differ by a unit per rate on the same order.

### Example 1: US sales tax, exclusive, two components

The `us` preset creates a "Prepared food" class whose default rate has two components:

```json
{ "outlet_id": null, "order_type": null, "components": [{ "name": "State sales tax", "bps": 400 }, { "name": "Local sales tax", "bps": 450 }] }
```

A burger at 12.99, two fries at 3.49 and a soda at 2.49 (reference case R154, `cases-regions.ts`):

| | Amount |
|-|-|
| Subtotal | 22.46 |
| State sales tax (4% of 22.46 = 0.8984) | 0.90 |
| Local sales tax (4.5% of 22.46 = 1.0107) | 1.01 |
| Total | 24.37 |

Per line, the local tax would round to 0.58 + 0.31 + 0.11 = 1.00, a cent short of 4.5% of the order, which is why the preset rounds per rate. An outlet in a city with a different local rate gets its own rate on the same class:

```json
{ "outlet_id": "<outlet id>", "order_type": null, "components": [{ "name": "State sales tax", "bps": 400 }, { "name": "Local sales tax", "bps": 500 }] }
```

### Example 2: EU VAT, inclusive, two rates

The `eu-vat` preset creates "Standard rate" (VAT 20%) and "Reduced rate" (VAT 10%) classes, with prices tax-inclusive. Two glasses of wine at 9.00 and a water at 3.50 are standard-rated, a pasta at 14.50 is reduced-rated, and a 10% off the bill discount applies (reference case R155):

| | Amount |
|-|-|
| Wine 2 x 9.00, water 3.50, pasta 14.50 | 36.00 |
| 10% off the bill | -3.60 |
| Total | 32.40 |
| VAT 20% (included): 20/120 of 19.35 (16.20 + 3.15) = 3.225 | 3.23 |
| VAT 10% (included): 10/110 of 13.05 = 1.186 | 1.19 |

In inclusive mode the total is what the guest pays and each component is printed after it as "(included)". The discount lowers the taxed amount of the lines it reduces, so VAT is worked out on the discounted prices. A fee such as a service charge names its own tax class (`tax_class_id`, or null for an untaxed fee such as a deposit); it does not follow the rate of the line it sits on.

Japan's takeaway rate is the same mechanism with an order type: the `jp` preset's food class has a 10% default rate and an 8% rate for `takeaway`, `pickup` and `delivery`.

## Currency and locale

Every amount in the API is an integer in minor units. To display one, divide by `10 ** currency_exponent`, or use `formatMoney(amount, { currency, locale })` from `@sail/shared`. Neither currency nor locale has a default anywhere: the web apps read them from the merchant settings, guest sessions and digital receipts carry them (`settings` on the session, `currency` and `header.locale` on the bill document), and printed tickets use the merchant's locale and time zone. CSV imports read prices with the currency's decimals and `.` as the decimal mark ([csv-mapping.md](csv-mapping.md)).

## Cash rounding and denominations

Cash rounding applies only when a tender with `is_cash` settles the rest of a bill: the balance rounds to the nearest increment, halves up, and the difference is stored on the payment as its own figure. It never changes tax or line amounts and never applies to card or other tenders. Cash refunds round the same way. Expected cash at shift close includes the rounding.

A cash tip is part of the cash handed over, never part of the change: change = tendered − bill − rounding − tip. The tip stays in the drawer, so expected cash includes cash tips, and with cash rounding on a cash tip must be a whole number of rounding steps ([pricing-semantics.md](pricing-semantics.md#9-register-rules-around-the-bill-server-not-the-engine)).

`cash_denominations` drives the POS cash counter at shift open and close. When the counted cash differs from the expected cash by more than `cash_variance_threshold`, `shifts.close` refuses to close without a reason.

## Tenders and approvals

Tenders are rows in `tender_types` (Settings > Payment methods, or `/v1/tender-types`):

| Flag | Effect |
|-|-|
| `is_cash` | Cash rounding applies; counts towards expected cash |
| `opens_drawer` | Stored and imported, but not used by any logic yet |
| `is_terminal` | A card or wallet tender. Without `provider`, it is taken on a standalone terminal and recorded by hand |
| `provider`, `terminal_id` | Set together. The POS sends the payment to that provider's terminal and the register records it when the provider approves; it cannot be recorded by hand. Never on a cash tender |
| `requires_approval` | A Cashier needs a Manager, or a Manager's PIN for that exact payment and reference. On by default for a tender that is neither cash nor a terminal (a house account) |
| `requires_reference` | A payment without a reference is refused |

### Payment providers

A provider is registered in the server by name (see [how-to.md](how-to.md#5-write-a-payment-provider)); the only one built in is `simulator`, for development and tests. To use one:

1. An Admin stores the secret the provider signs this merchant's webhooks with: `PUT /v1/payment-providers/{provider}` with `{ "webhook_secret": "..." }` (24 to 200 characters; it is never returned). The response gives the webhook path, `/v1/webhooks/payments/{provider}/{merchant_id}`, to enter at the provider.
2. Create or edit a tender with `provider` and `terminal_id` (`/v1/tender-types`). Keep a by-hand card tender as well, for when the terminal is down.
3. Run the worker (`--role=worker`): it sends payments to the terminal, polls for answers a webhook did not bring, and expires payments the terminal never answered (after 120 s).

The simulator needs `PAYMENT_SIMULATOR_URL` pointing at `pnpm --filter @sail/server sim:payments` (or the one `dev:local` starts on a free port and writes to `.dev-local.json`). The demo merchant has a "Card (terminal)" tender on the simulator's terminal `sim-1` next to the by-hand "Card". Tell the simulator how the next payment on a terminal ends with `POST {simulator}/terminals/sim-1/next` and `{ "outcome": "decline" }`: `approve` (the default), `decline`, `timeout`, `duplicate` (the webhook arrives twice) or `late` (approved after the register has given up, so the approval is voided).

A tip on a terminal payment is charged with the amount and recorded on the payment; cash rounding never applies to it. Voiding a payment (`payments.void`) needs Manager+ or a manager's approval, while its shift is open and its business day is not closed; see [architecture.md](architecture.md#payments).

Who may do what is the fixed matrix in `packages/shared/src/roles.ts`, not a setting. A few entries: recording a payment or sending one to a terminal needs Cashier+; refunds, voiding a payment, reopening an order, open prices and voiding a sent item need Manager+ or a manager approval; editing configuration, staff and pricing rules needs Admin. A manual pricing rule (a discount or waiver staff apply) carries its own `min_role`, whether a manager may approve it for a lower role (`override_allowed`) and whether a reason is required (`reason_required`).

## Time zone and business day

Every "today" in the register comes from the business date, never the calendar date: daily stock caps, sold out for today, shift and day close, Z-reports, refund dating, reopen and the print-health report. The business date is the local date in `timezone`, shifted back by `business_day_cutoff`, so with a 04:00 cutoff a sale at 01:30 belongs to the day before. A cutoff that falls in a daylight-saving gap ends the day at the first valid instant after it; one in an overlap ends it at its first occurrence. Pricing-rule dates and other date inputs in the back office are entered in the merchant's time zone. Outlet opening hours (`hours`) and the Service theme start time (`service_theme_from`) are per outlet.
