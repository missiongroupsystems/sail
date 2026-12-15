# POS menu buttons: colour, label, order and duplicates

Managers change a station's menu buttons on the POS itself, on the order screen. A station shows one layout: stations given the same layout (by an import) share its buttons, so a change on one shows on all of them. A station with no layout shows the menu's own buttons until its first save, which gives it a layout of its own. The menu, the products and their prices stay as they are in the back office.

## Edit the buttons

1. Open an order (a table or a takeaway). In the user menu (your name, top right), choose Edit buttons. A Server or Cashier is asked for a Manager's PIN; the approval covers this station's buttons only.
2. Tap a button to change its label or colour, move it earlier or later, or duplicate it onto another section. Colour and the section's name (Colour Mains) above the buttons give every button in that section one colour. Press and move a button to drag it into place.
3. Save. Cancel leaves the buttons as they were.

Edit buttons is greyed out offline and while the order is still sending taps to the register ("Sending"). Leaving the order, or a lock, leaves edit mode without saving.

## What changes, and what does not

- A label is the button's own. Bills, receipts, kitchen tickets, reports and the menu search keep the product's name. Rename the product itself in the back office (Menu > Products).
- A duplicate is a second button for the same product. Take it off again from its sheet (Remove this button). The last button of a product cannot be removed: the menu decides what is sold.
- Colours are the 12 tile colours, which keep text readable in the Day and Service themes.
- Price is shown to an Admin only, as the register lets only an Admin change a product's price. It is the product's price everywhere it is sold (every menu and outlet), not this button's.

## New, archived and sold-out products

The saved buttons are matched with the live menu each time the POS reads them. A product added to the menu later gets a button at the end of its section (a new page named after the section when the station has none for it); an archived product, or one taken off the menu, loses its buttons; a sold-out product keeps its button, marked Sold out. Nothing needs to be edited for this.

## "Someone else changed these buttons"

Two people saved the same station's buttons, and the other save landed first. Your changes are still on screen and not saved. Load theirs shows the saved buttons; make your change again and Save.

## Who did what

Each save is on the audit trail as `layouts.update` (the first save of a station as `layouts.create`), with the person and, for a Server or Cashier, the approving Manager. A price change is `products.update`.
