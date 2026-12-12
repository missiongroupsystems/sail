import assert from "node:assert/strict";
import { test } from "node:test";
import { forwardedRequestHeaders, relayedResponse } from "./api-proxy";

test("a photo's If-None-Match is sent on to the register, and its 304 comes back with no body", async () => {
  const sent = forwardedRequestHeaders(new Headers({ "if-none-match": '"0123456789abcdef"', cookie: "sail_session=x" }));
  assert.equal(sent.get("if-none-match"), '"0123456789abcdef"');
  assert.equal(sent.get("cookie"), null, "the cookie stays with the proxy");
  const back = relayedResponse(new Response(null, { status: 304, headers: { etag: '"0123456789abcdef"', "cache-control": "public, max-age=31536000, immutable" } }));
  assert.equal(back.status, 304);
  assert.equal(back.headers.get("etag"), '"0123456789abcdef"');
  assert.equal(back.headers.get("cache-control"), "public, max-age=31536000, immutable");
  assert.equal(back.body, null);
});

test("any other answer is relayed with its status and body", async () => {
  const back = relayedResponse(new Response("bytes", { status: 200, headers: { "content-type": "image/webp", "set-cookie": "x=1" } }));
  assert.equal(back.status, 200);
  assert.equal(back.headers.get("content-type"), "image/webp");
  assert.equal(back.headers.get("set-cookie"), null);
  assert.equal(await back.text(), "bytes");
});
