import { API, devLocal, expect, GUEST, pairAndSignIn, register, test, textContrast } from "./fixtures";

const SERVER_PIN = "444444"; // Sam Server accepts QR orders

test("guest: a QR order from the table arrives on the POS, is accepted, and shows on the phone under its round", async ({ browser, page, watch }) => {
  test.setTimeout(300_000);
  const { outletId, brandId } = devLocal();

  // Staff seat a free table and show its QR code (back-office steps, through the register).
  const floor = await register<{ data: { tables: { id: string; name: string; order: unknown }[] } }>("GET", `/v1/outlets/${outletId}/floor`);
  const table = floor.data.tables.find((t) => !t.order);
  if (!table) throw new Error("No free table left in the demo outlet");
  await register("POST", "/v1/orders", { order_id: crypto.randomUUID(), order_type: "dine_in", table_id: table.id, pax: 2, outlet_id: outletId, brand_id: brandId });
  const qr = await register<{ data: { url: string } }>("POST", `/v1/tables/${table.id}/qr/rotate`, {});
  const token = qr.data.url.split("/t/")[1]!;

  const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
  watch.attach(phone);

  await test.step("the guest opens the menu: no open-price item, readable names", async () => {
    await phone.goto(`${GUEST}/t/${token}`);
    await expect(phone.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(phone.getByRole("button", { name: /^Laksa,/ })).toBeVisible();
    await expect(phone.getByRole("button", { name: /^Open item,/ })).toHaveCount(0);
    const { ratio, color, background } = await textContrast(phone, 'button[aria-label^="Laksa,"] .font-display');
    expect(ratio, `menu item name ${color} on ${background}`).toBeGreaterThanOrEqual(4.5);
  });

  await test.step("the guest orders Laksa with the default protein, and a Kopi", async () => {
    await phone.getByRole("button", { name: /^Laksa,/ }).click();
    const sheet = phone.getByRole("dialog", { name: "Laksa" });
    await expect(sheet.getByRole("radio", { name: /^Prawn/ })).toBeChecked();
    await sheet.getByRole("button", { name: /^Add to order/ }).click();
    await expect(sheet).toBeHidden();
    await phone.getByRole("button", { name: /^Kopi,/ }).click();
    await phone.getByRole("dialog", { name: "Kopi" }).getByRole("button", { name: /^Add to order/ }).click();
    await phone.getByRole("button", { name: /^View your order, 2 items/ }).click();
    await phone.getByRole("button", { name: /^Send/ }).first().click();
    await expect(phone.getByRole("heading", { name: "Order sent" })).toBeVisible();
  });

  await test.step("staff accept it from the POS Now rail", async () => {
    await pairAndSignIn(page, SERVER_PIN);
    const rail = page.getByRole("complementary", { name: "Now" });
    const item = rail.getByRole("listitem").filter({ hasText: `Table ${table.name} · QR order` }).first();
    await expect(item).toBeVisible();
    await item.getByRole("button", { name: "Accept" }).click();
    await expect(rail.getByText(`Table ${table.name} · QR order`)).toHaveCount(0);
  });

  await test.step("the phone shows the round accepted, its lines under the round and marked as the guest's", async () => {
    await expect(phone.getByRole("list", { name: "Order progress" })).toBeVisible();
    await phone.getByRole("button", { name: /^See the whole table/ }).click();
    const round = phone.getByRole("region", { name: /^Order sent / });
    await expect(round).toContainText("Laksa (Prawn)");
    await expect(round).toContainText("Kopi");
    await expect(phone.getByRole("region", { name: "Added by staff" })).toHaveCount(0);
  });
});

test("guest: beside a waiting QR order, Release all releases only the staff's held line, and the waiting line opens no line sheet", async ({ page, watch }) => {
  test.setTimeout(300_000);
  const { outletId, brandId } = devLocal();
  const floor = await register<{ data: { tables: { id: string; name: string; area_id: string; order: unknown }[] } }>("GET", `/v1/outlets/${outletId}/floor`);
  // A free table in the area the POS floor opens on, so its button is on screen.
  const table = floor.data.tables.find((t) => !t.order && t.area_id === floor.data.tables[0]!.area_id);
  if (!table) throw new Error("No free table left in the floor's first area");
  const products = await register<{ data: { id: string; name: string }[] }>("GET", "/v1/products?limit=100");
  const pid = (name: string) => products.data.find((p) => p.name === name)!.id;
  const orderId = crypto.randomUUID();
  await register("POST", "/v1/orders", { order_id: orderId, order_type: "dine_in", table_id: table.id, pax: 2, outlet_id: outletId, brand_id: brandId });
  try {
    // Staff hold a Mee Goreng; the guest's QR order of a Kopi waits for staff (its line is held too, until accepted).
    await register("POST", `/v1/orders/${orderId}/lines`, { lines: [{ line_id: crypto.randomUUID(), product_id: pid("Mee Goreng"), quantity: 1, hold: true }] });
    const qr = await register<{ data: { url: string } }>("POST", `/v1/tables/${table.id}/qr/rotate`, {});
    const session = await fetch(`${API}/v1/guest/sessions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: qr.data.url.split("/t/")[1], device_id: `e2e-${crypto.randomUUID()}` }) });
    const guestToken = ((await session.json()) as { data: { guest_token: string } }).data.guest_token;
    const kopiLine = crypto.randomUUID();
    const round = await fetch(`${API}/v1/guest/rounds`, { method: "POST", headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID(), authorization: `Bearer ${guestToken}` }, body: JSON.stringify({ round_id: crypto.randomUUID(), lines: [{ line_id: kopiLine, product_id: pid("Kopi"), quantity: 1 }] }) });
    expect(round.status).toBe(201);

    await pairAndSignIn(page, SERVER_PIN);
    await page.getByRole("button", { name: new RegExp(`^Table ${table.name},`) }).first().click();
    const order = page.getByRole("region", { name: "Order" });
    await expect(order.getByText("QR order waiting")).toBeVisible();
    await expect(order.getByRole("button", { name: "1 Mee Goreng, held" })).toBeVisible();

    await test.step("the waiting Kopi is not a button: no line sheet to edit, void or hold it; Accept and Reject stay", async () => {
      await expect(order.getByText("Kopi", { exact: true })).toBeVisible();
      await expect(order.getByRole("button", { name: /Kopi/ })).toHaveCount(0);
      await order.getByText("Kopi", { exact: true }).click();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(order.getByRole("button", { name: "Reject" })).toBeVisible();
    });

    await test.step("Release all puts the Mee Goreng back to New, with no refusal, and leaves the QR order waiting", async () => {
      // The watch fixture fails the test on any 4xx: a hold: false sent for the waiting Kopi is refused with 409.
      await order.getByRole("button", { name: "Release all" }).click();
      await expect(page.getByRole("button", { name: "Send 1 to kitchen" })).toBeVisible();
      await expect(order.getByRole("button", { name: "1 Mee Goreng, held" })).toHaveCount(0);
      await expect(order.getByText("QR order waiting")).toBeVisible();
      const snap = await register<{ data: { lines: { id: string; status: string }[] } }>("GET", `/v1/orders/${orderId}`);
      expect(snap.data.lines.find((l) => l.id === kopiLine)?.status).toBe("held");
      expect(snap.data.lines.filter((l) => l.id !== kopiLine).map((l) => l.status)).toEqual(["pending"]);
    });
  } finally {
    const rounds = await register<{ data: { id: string; order_id: string }[] }>("GET", `/v1/outlets/${outletId}/rounds?status=pending`).catch(() => ({ data: [] }));
    for (const r of rounds.data.filter((x) => x.order_id === orderId)) await register("POST", `/v1/rounds/${r.id}/reject`, { reason: "End-to-end test" }).catch(() => undefined);
    await register("POST", `/v1/orders/${orderId}/cancel`, { reason: "End-to-end test" }).catch(() => undefined);
  }
});
