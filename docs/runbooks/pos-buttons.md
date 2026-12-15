# POS menu buttons: colour, label, order, duplicates and photos

Managers change a station's menu buttons on the POS itself, on the order screen. A station shows one layout. Stations given the same layout (by an import, or by an Admin in the back office) share its buttons: only an Admin can change shared buttons, and a Manager who tries is told so. To let a Manager edit one station's buttons, an Admin gives that station a layout of its own. A station with no layout shows the menu's own buttons until its first save, which gives it a layout of its own. The menu, the products and their prices stay as they are in the back office.

## Edit the buttons

1. Open an order (a table or a takeaway). In the user menu (your name, top right), choose Edit buttons. A Server or Cashier is asked for a Manager's PIN; the approval covers this station's buttons only. A Manager edits only the buttons of the station they are signed in at, never from the back office.
2. The line under Menu buttons says how: tap a button to edit it, hold and drag to move it. Tap a button to change its label (up to 40 characters) or colour, move it earlier or later, or duplicate it onto another section. Reset gives it back its product's name and the default colour. Colour and the section's name (Colour Mains) above the buttons give every button shown in that section one colour (a hidden button keeps its own). To drag a button into place, press and hold it for a moment, then move it (with a mouse, press and move); near the top or bottom the buttons scroll. A quick swipe scrolls the buttons, and a hold let go without moving opens the button as a tap does.
3. Save. Cancel leaves the buttons as they were, after asking once when something was changed.

Edit buttons is greyed out offline and while the order is still sending taps to the register ("Sending"). With unsaved changes, every way out you start (Floor, Orders or Shift at the top, back, Switch user, Sign out) asks the same Discard changes? as Cancel. A way out tapped while a save is on its way waits for it: it goes on once the buttons are saved and stays when the save is refused. The order closing (paid on another till) or a lock leaves edit mode without asking and without saving, and the Manager's approval goes with it. When the buttons cannot be read (the register does not answer), the editor says so with Retry.

## Photos on the buttons

Buttons are text and colour by default. To show each product's photo on its button, a Manager (or above) turns on Show photos above the buttons in edit mode, then saves. The buttons in edit mode follow the switch at once, so you see what the order screen will show; Cancel drops it with your other changes.

- The choice is the station's layout's: it is saved with the buttons, under the same rules (own station only below Admin, and "Someone else changed these buttons" when another save landed first). Stations that share a layout share the choice too: each of them shows the same setting, and only an Admin can change it there.
- With photos on, each product button shows its photo across the top (the photo from the back office, Menu > Products), and a product without one, or whose photo cannot be loaded (offline, or the register busy), shows a quiet placeholder (a light fork-and-knife glyph on a grey band), so the grid stays even. A folder shows the same band with a folder glyph. Every button grows to one height, 140 pixels instead of 96 (a 56-pixel band, the name straight under it, the price at the foot); the name, price, colour dot, count, "3 left", Sold out and the Manager mark all stay, and one tap still adds an item. Fewer buttons fit on the screen at once: at 1180 by 820 the order screen shows 12 whole buttons with photos on against 15 with them off, and at 1024 by 768, 9 against 15.
- The POS loads each photo's small copy, only as the button scrolls into view, and keeps it once loaded: its address changes only when the photo does. When the back office saves a photo (at most 1600 pixels a side and 400 KB, for the guest app and the back office) it also saves a small copy from the same crop, at most 320 pixels a side and 60 KB, for the buttons. Replacing a photo replaces its small copy; removing it removes both.
- A photo saved before small copies existed, or by an API client that sent none, has no small copy: its button loads the photo itself, which still shows, only with more to download. To give it one, choose the photo again in the back office (Menu > Products, Replace) and save.
- With photos off the buttons are exactly as before.

## What changes, and what does not

- A label is the button's own. Bills, receipts, kitchen tickets, reports and the menu search keep the product's name. Rename the product itself in the back office (Menu > Products).
- A duplicate is a second button for the same product. Take it off again from its sheet (Remove this button). The last button of a product cannot be removed: the menu decides what is sold.
- Colours are the 12 tile colours, which keep text readable in the Day and Service themes.
- Who may use a button (its access level) is set by an Admin in the back office. The level controls what the POS shows; it is not checked when an order line is added. Below Admin a save follows the product, against the layout as stored:
  - a button whose id and product are unchanged keeps its level;
  - any other button (a duplicate, a new one, or one pointed at another product) takes a level that product's buttons already have, and a product with no button yet is for everyone;
  - a product with a button above everyone keeps at least one button (the editor never offers to remove the last one);
  - a folder keeps its level; a new one is for everyone.
  The editor only makes changes that fit this, so a duplicate keeps the level of the button it was made from.
- A Manager, Finance or Admin can change the product's price from its sheet (Change price). It changes the product's base price, not this button's alone. A price set for one order type (for example Takeaway) stays as it is: when the order on screen has such a price, the sheet says so, and that order's button does not change. The keypad opens on the current price: the first key typed replaces it (Now $16.00 stays under it), and backspace clears it. The confirm button names the old and the new price (Change $16.00 to $1.60). A Server or Cashier with a Manager's approval to edit the buttons cannot change a price.
- Below Admin a layout has at most 20 pages, 120 buttons a page and 600 in all (a folder's buttons count). An Admin sets up a bigger one.
- Buttons saved before each had an id of its own can share an id. The editor gives a later one an id of its own when it opens them (label, colour and access level as they were), and the next save stores it.

## New, archived and sold-out products

The saved buttons are matched with the live menu each time the POS reads them. A product added to the menu later gets a button at the end of its section (a new page named after the section when the station has none for it); an archived product, or one taken off the menu, is not shown; a sold-out product keeps its button, marked Sold out. A hidden button is kept as it was (its label, colour and access level), also through later saves, and shows again when its product is back on the menu. Nothing needs to be edited for this.

## "Someone else changed these buttons"

Two people saved the same station's buttons, and the other save landed first. Your changes are still on screen and not saved. The choices are Load theirs, which shows the saved buttons (make your change again and Save), or Cancel.

## Who did what

Each save is on the audit trail as `layouts.update` (the first save of a station as `layouts.create`; turning photos on or off is noted as `show_photos`), with the person and, for a Server or Cashier, the approving Manager. A price change from the POS is `products.set_pos_price`, with the old and the new price.
