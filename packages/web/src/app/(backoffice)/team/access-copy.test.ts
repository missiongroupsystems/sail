import assert from "node:assert/strict";
import { test } from "node:test";
import { accessCopy } from "./access-copy";

const link = { url: "https://backoffice.test/set-password#token=t", email: "pat@example.com" };

test("mail off: nothing promised before, and the Admin sends the link", () => {
  assert.equal(accessCopy({ emailLinks: false, email: "pat@example.com", offersLink: true, shown: null }).before, null);
  assert.equal(accessCopy({ emailLinks: false, email: "pat@example.com", offersLink: true, shown: { ...link, emailed: false } }).linkNote, "Send it to them yourself. ");
});

test("mail on, before a link: says where it will go, only when a link can be made", () => {
  assert.equal(accessCopy({ emailLinks: true, email: "pat@example.com", offersLink: true, shown: null }).before, "We’ll email the link to pat@example.com.");
  assert.equal(accessCopy({ emailLinks: true, email: "pat@example.com", offersLink: false, shown: null }).before, null);
  assert.equal(accessCopy({ emailLinks: true, email: null, offersLink: true, shown: null }).before, null);
});

test("mail on, emailed: names the address, and the before line is gone", () => {
  const c = accessCopy({ emailLinks: true, email: "pat@example.com", offersLink: true, shown: { ...link, emailed: true } });
  assert.equal(c.linkNote, "Emailed to pat@example.com. ");
  assert.equal(c.before, null);
});

test("mail on, not emailed (failed, a second link within a minute, or past the hourly cap): the Admin sends it", () => {
  const c = accessCopy({ emailLinks: true, email: "pat@example.com", offersLink: true, shown: { ...link, emailed: false } });
  assert.equal(c.linkNote, "We could not email it. Send it to them yourself. ");
});
