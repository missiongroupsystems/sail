import "../../../../test/dom";
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { LocaleProvider } from "@sail/ui";
import { Owing } from "./OrdersView";

const text = (status: string, balance: number, paid_total = 437) => {
  const el = document.createElement("div");
  el.innerHTML = renderToStaticMarkup(
    <LocaleProvider settings={{ currency: "USD", currencyExponent: 2, locale: "en-US", timeZone: "UTC" }}>
      <Owing order={{ status, paid_total, balance } as never} />
    </LocaleProvider>,
  );
  return el.textContent;
};

test("an order says what it still owes, or is owed, and nothing when it is settled or cancelled", () => {
  assert.equal(text("fired", 563), "$5.63 still to pay");
  assert.equal(text("fired", 1000, 0), "Unpaid", "nothing paid: the total is not said twice");
  assert.equal(text("completed", -200), "$2.00 owed to the guest");
  assert.equal(text("completed", 0), "");
  assert.equal(text("cancelled", 563), "");
});
