import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CloseDayButton } from "./CloseDayButton";

const render = (state: "loading" | "open" | "closed", blocked = false) => renderToStaticMarkup(<CloseDayButton state={state} blocked={blocked} onPress={() => {}} />);
const disabled = (html: string) => /<button[^>]*\sdisabled=""/.test(html);

test("until the shown day's report has loaded, the close button is not offered", () => {
  const loading = render("loading");
  assert.ok(disabled(loading), loading);
  assert.ok(loading.includes(">Close business day…<"));
});

test("an open day offers the close; a closed one says so and offers nothing", () => {
  assert.ok(!disabled(render("open")));
  assert.ok(disabled(render("open", true)));
  const closed = render("closed");
  assert.ok(disabled(closed));
  assert.ok(closed.includes(">Business day closed<"));
});
