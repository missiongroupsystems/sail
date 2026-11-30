import type { Page } from "@playwright/test";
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

test("guest: after a send-and-hold accept, the phone shows the held Main as accepted, and the round is Done only once the Main is made", async ({ browser, watch }) => {
  test.setTimeout(300_000);
  const { outletId, brandId } = devLocal();
  const merchant = await register<{ data: { settings: { course_names: string[] } } }>("GET", "/v1/merchant");
  const namesBefore = merchant.data.settings.course_names;
  const products = await register<{ data: { id: string; name: string; default_course_no: number | null }[] }>("GET", "/v1/products?limit=100");
  const kopi = products.data.find((p) => p.name === "Kopi")!;
  const mee = products.data.find((p) => p.name === "Mee Goreng")!;
  const floor = await register<{ data: { tables: { id: string; name: string; order: unknown }[] } }>("GET", `/v1/outlets/${outletId}/floor`);
  const table = floor.data.tables.find((t) => !t.order);
  if (!table) throw new Error("No free table left in the demo outlet");
  const orderId = crypto.randomUUID();
  const bumpAll = async () => {
    const tickets = await register<{ data: { id: string; order_id: string; status: string }[] }>("GET", `/v1/outlets/${outletId}/kitchen-tickets`);
    for (const t of tickets.data.filter((x) => x.order_id === orderId && x.status !== "ready")) await register("POST", `/v1/kitchen-tickets/${t.id}/bump`, {});
  };
  let openPhone: Page | null = null;
  try {
    // Kopi is a Starter and Mee Goreng a Main, by their products' default courses (a guest cannot choose one).
    await register("PATCH", "/v1/merchant/settings", { course_names: ["Starters", "Mains"] });
    await register("PATCH", `/v1/products/${kopi.id}`, { default_course_no: 1 });
    await register("PATCH", `/v1/products/${mee.id}`, { default_course_no: 2 });
    await register("POST", "/v1/orders", { order_id: orderId, order_type: "dine_in", table_id: table.id, pax: 2, outlet_id: outletId, brand_id: brandId });
    const qr = await register<{ data: { url: string } }>("POST", `/v1/tables/${table.id}/qr/rotate`, {});
    const token = qr.data.url.split("/t/")[1]!;
    const session = await fetch(`${API}/v1/guest/sessions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token, device_id: `e2e-${crypto.randomUUID()}` }) });
    const guestToken = ((await session.json()) as { data: { guest_token: string } }).data.guest_token;
    const roundId = crypto.randomUUID();
    const round = await fetch(`${API}/v1/guest/rounds`, { method: "POST", headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID(), authorization: `Bearer ${guestToken}` }, body: JSON.stringify({ round_id: roundId, lines: [{ line_id: crypto.randomUUID(), product_id: kopi.id, quantity: 1 }, { line_id: crypto.randomUUID(), product_id: mee.id, quantity: 1 }] }) });
    expect(round.status).toBe(201);
    // Staff accept it with send-and-hold: the Kopi goes, the Mee Goreng stays held as the order's own.
    const accepted = await register<{ data: { lines: { product_id: string; status: string }[] } }>("POST", `/v1/rounds/${roundId}/accept`, { hold_later: true });
    expect(accepted.data.lines.map((l) => [l.product_id, l.status])).toEqual([
      [kopi.id, "fired"],
      [mee.id, "held"],
    ]);

    const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
    openPhone = phone;
    watch.attach(phone);
    const ourTable = async () => {
      await phone.goto(`${GUEST}/t/${token}`);
      // This phone sent nothing itself, so the menu's link opens the table's order straight away.
      await phone.getByRole("button", { name: /^See what the table has ordered/ }).click();
      await expect(phone.getByRole("heading", { name: "Our table" })).toBeVisible();
      return phone.getByRole("region", { name: /^Order sent / });
    };
    const lineOf = (card: ReturnType<typeof phone.getByRole>, name: string) => card.getByRole("listitem").filter({ hasText: name });

    await test.step("the held Mee Goreng reads Accepted, not Waiting for staff, and the round is Preparing", async () => {
      const card = await ourTable();
      await expect(card.getByText("Preparing", { exact: true })).toBeVisible();
      await expect(lineOf(card, "Mee Goreng")).toContainText("Accepted");
      await expect(card).not.toContainText("Waiting for staff");
      await phone.screenshot({ path: test.info().outputPath("held-main-accepted.png") });
    });

    await test.step("the Kopi bumped: the Kopi is Done, the round is not, while the Mee Goreng is still to come", async () => {
      await bumpAll();
      const card = await ourTable();
      await expect(lineOf(card, "Kopi")).toContainText("Done");
      await expect(lineOf(card, "Mee Goreng")).toContainText("Accepted");
      // The round's own pill: still Preparing (it read Done here before, with the Main not yet made).
      await expect(card.getByText("Preparing", { exact: true })).toBeVisible();
      await phone.screenshot({ path: test.info().outputPath("starter-done-main-held.png") });
    });

    await test.step("the Mains sent and bumped: the round is Done", async () => {
      await register("POST", `/v1/orders/${orderId}/fire`, { course_no: 2 });
      await bumpAll();
      const card = await ourTable();
      await expect(card.getByText("Done").first()).toBeVisible();
      await expect(card).not.toContainText("Preparing");
      await expect(card).not.toContainText("Accepted");
    });
  } finally {
    // The phone goes first: cancelling the order ends its guest session, and a phone still open then reads the order
    // once more and is refused (401), which the watch counts.
    await openPhone?.close().catch(() => undefined);
    const snap = await register<{ data: { lines: { id: string; status: string }[] } }>("GET", `/v1/orders/${orderId}`).catch(() => ({ data: { lines: [] } }));
    for (const l of snap.data.lines.filter((x) => x.status !== "voided")) await register("POST", `/v1/orders/${orderId}/lines/${l.id}/void`, { reason_text: "End-to-end test" }).catch(() => undefined);
    await register("POST", `/v1/orders/${orderId}/cancel`, { reason: "End-to-end test" }).catch(() => undefined);
    await register("PATCH", `/v1/products/${kopi.id}`, { default_course_no: kopi.default_course_no }).catch(() => undefined);
    await register("PATCH", `/v1/products/${mee.id}`, { default_course_no: mee.default_course_no }).catch(() => undefined);
    await register("PATCH", "/v1/merchant/settings", { course_names: namesBefore }).catch(() => undefined);
  }
});
