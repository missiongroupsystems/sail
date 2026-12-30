import { devLocal, expect, keyIn, pairAndSignIn, register, SG_ADMIN, signInBackOffice, test, WEB } from "./fixtures";

const MANAGER_PIN = "222222"; // Mia Manager (dev seed): takes the order and the payment
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");

test.use({ viewport: { width: 1180, height: 820 } });

/**
 * The counter from the customer's side: a screen of its own shows what the cashier keys in, the amount to pay with the
 * code to scan, and the number to collect with, then waits for the next customer. The figures on it are the POS's.
 */
test("customer display: set up in the back office, it follows one POS station from the first item to the paid order", async ({ browser, page, watch }) => {
  test.setTimeout(600_000);
  const { outletId, admin_password } = devLocal();
  const key = Math.random().toString(36).slice(2, 6);
  const till = (await register<{ data: { id: string } }>("POST", "/v1/stations", { outlet_id: outletId, name: `Counter ${key}`, home: "takeaway" })).data.id;
  const tender = (await register<{ data: { id: string } }>("POST", "/v1/tender-types", { name: `Bank QR ${key}` })).data.id;
  let display = "";
  const officeContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const screenContext = await browser.newContext({ viewport: { width: 1180, height: 820 } });
  try {
    await test.step("the back office adds the display, choosing the station it shows and the code to scan", async () => {
      const office = await officeContext.newPage();
      watch.attach(office);
      await signInBackOffice(office, SG_ADMIN, admin_password, "/settings/stations");
      await office.getByRole("button", { name: "Add station" }).click();
      const sheet = office.getByRole("dialog", { name: "New station" });
      await sheet.getByRole("textbox", { name: "Name" }).fill(`Screen ${key}`);
      const choose = async (label: RegExp, option: RegExp) => {
        await sheet.getByRole("button", { name: label }).click();
        await office.getByRole("option", { name: option }).click();
      };
      await choose(/Kind/, /^Customer display/);
      await sheet.getByRole("button", { name: "Add station" }).click();
      await expect(sheet.getByText("Choose the POS station it shows")).toBeVisible();
      await choose(/Shows the order on/, new RegExp(`^Counter ${key}`));
      await choose(/Between customers/, /POS menu/);
      await sheet.getByLabel("Payment QR code file").setInputFiles({ name: "code.png", mimeType: "image/png", buffer: PNG });
      await choose(/Payment method/, new RegExp(`^Bank QR ${key}`));
      await sheet.getByRole("button", { name: "Add station" }).click();
      await expect(sheet).toBeHidden();
      await expect(office.getByText(`Customer display for Counter ${key}`)).toBeVisible();
      const stations = await register<{ data: { id: string; name: string }[] }>("GET", `/v1/outlets/${outletId}/stations`);
      display = stations.data.find((s) => s.name === `Screen ${key}`)!.id;
    });

    const screen = await screenContext.newPage();
    watch.attach(screen);
    await test.step("the screen pairs without a PIN and welcomes the next customer", async () => {
      const { data } = await register<{ data: { code: string } }>("POST", `/v1/stations/${display}/pairing-code`, {});
      await screen.goto(`${WEB}/customer`);
      await expect(screen.getByRole("heading", { name: "Pair this screen to a station" })).toBeVisible({ timeout: 180_000 });
      await keyIn(screen, "PIN keys", data.code);
      await screen.getByRole("button", { name: "Pair this screen" }).click();
      await expect(screen.getByRole("heading", { name: "Good to see you" })).toBeVisible();
      await expect(screen.getByText("Mee Goreng")).toBeVisible();
    });

    const payButton = page.getByRole("button", { name: /^Pay \D*\d/ });
    /** What the POS asks for now, as it writes it. */
    const asked = async () => (await payButton.getAttribute("aria-label"))!.replace(/^Pay /, "");
    const method = (name: string) => page.getByRole("group", { name: "Payment method" }).getByRole("button", { name, exact: true });
    await test.step("each item shows as it is keyed in, with the POS's own total", async () => {
      await pairAndSignIn(page, MANAGER_PIN, "sg", till);
      await page.getByRole("button", { name: /^Mee Goreng,/ }).click();
      await expect(screen.getByText("1 item", { exact: true })).toBeVisible();
      await expect(screen.getByText("Mee Goreng")).toBeVisible();
      await page.getByRole("button", { name: /^Char Kway Teow,/ }).click();
      await expect(screen.getByText("2 items", { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Send 2 to kitchen" }).click();
      await expect(screen.getByRole("main")).toContainText(await asked());
      await expect(screen.getByText("Total", { exact: true })).toBeVisible();
    });

    let due = "";
    await test.step("on Pay the code to scan shows only while its method is chosen", async () => {
      due = await asked();
      await payButton.click();
      await expect(screen.getByText("Please pay")).toBeVisible();
      await method(`Bank QR ${key}`).click();
      await expect(screen.getByRole("img", { name: `Bank QR ${key} code to scan` })).toBeVisible();
      await expect(screen.getByRole("main")).toContainText(due);
      await method("Cash").click();
      await expect(screen.getByRole("img", { name: /code to scan/ })).toBeHidden();
      await expect(screen.getByText("Mee Goreng")).toBeVisible();
      await method(`Bank QR ${key}`).click();
    });

    await test.step("paid: the order's number stays up after the cashier moves on, until the next customer's first item", async () => {
      await page.getByRole("button", { name: /^Charge / }).click();
      await expect(screen.getByRole("heading", { name: "Thank you" })).toBeVisible();
      await expect(screen.getByText(`Paid by Bank QR ${key}`)).toBeVisible();
      await expect(screen.getByRole("main")).toContainText(due);
      await expect(screen.getByRole("main")).toContainText(/Collect your order with this number\s*[A-Z]-\d+/);
      await page.getByRole("button", { name: /^Back to (orders|floor)$/ }).click();
      await expect(page.getByRole("navigation", { name: "Destinations" })).toBeVisible();
      await expect(screen.getByRole("heading", { name: "Thank you" })).toBeVisible();
      await page.getByRole("navigation", { name: "Destinations" }).getByRole("button", { name: "Floor", exact: true }).click();
      await page.getByRole("button", { name: "Takeaway order" }).click();
      await expect(screen.getByRole("heading", { name: "Thank you" })).toBeVisible();
      await page.getByRole("button", { name: /^Char Kway Teow,/ }).click();
      await expect(screen.getByRole("heading", { name: "Thank you" })).toBeHidden();
      await expect(screen.getByText("1 item", { exact: true })).toBeVisible();
    });

    await test.step("a locked POS clears the screen", async () => {
      await page.getByRole("button", { name: "Lock", exact: true }).click();
      await expect(page.getByRole("group", { name: "PIN keys" })).toBeVisible();
      await expect(screen.getByRole("heading", { name: "Good to see you" })).toBeVisible();
    });

    await test.step("cut off from the register, it shows no amount and sends the customer to the cashier", async () => {
      watch.allowConsole(/ERR_INTERNET_DISCONNECTED|Failed to load resource/);
      await screenContext.setOffline(true);
      await expect(screen.getByRole("heading", { name: "Please check your order with the cashier" })).toBeVisible({ timeout: 20_000 });
      await screenContext.setOffline(false);
      await expect(screen.getByRole("heading", { name: "Good to see you" })).toBeVisible({ timeout: 40_000 });
    });
  } finally {
    await officeContext.close();
    await screenContext.close();
    for (const id of [display, till]) if (id) await register("PATCH", `/v1/stations/${id}`, { archived: true });
    await register("PATCH", `/v1/tender-types/${tender}`, { archived: true });
  }
});
