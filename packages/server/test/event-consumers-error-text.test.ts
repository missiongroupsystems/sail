import { describe, expect, it } from "vitest";
import { consumerErrorText } from "../src/consumers/delivery.js";

/**
 * The error text a handler's failure leaves for every Admin of the merchant (docs/extensions.md, "Error text"): what
 * must be hidden, and what must stay readable. Each case is one message; `hide` lists the parts that must not be in
 * the stored text, `keep` the parts that must be, as written.
 */
type Case = { text: string; hide?: string[]; keep?: string[] };

const mustHide: Case[] = [
  { text: 'POST /journal failed: {"api_key":"KEY1234SECRET","page":2}', hide: ["KEY1234SECRET"], keep: ['"page":2'] },
  { text: '{"password": "hunter2 with spaces"}', hide: ["hunter2"] },
  { text: "config api_key: KEY1234SECRET is wrong", hide: ["KEY1234SECRET"], keep: ["is wrong"] },
  { text: "token: tok_9f8e7d rejected", hide: ["tok_9f8e7d"], keep: ["rejected"] },
  { text: "{'client_secret': 's3cr3t'}", hide: ["s3cr3t"] },
  { text: "GET https://stock.example/items?apiKey=k123&page=2", hide: ["k123"], keep: ["page=2", "stock.example/items"] },
  { text: "header x-api-key: abcdef123 refused", hide: ["abcdef123"], keep: ["refused"] },
  { text: "?access_token=tok_abc.def&auth_token=zzz9", hide: ["tok_abc.def", "zzz9"] },
  { text: "signed url X-Request-Signature=deadbeef01 expired", hide: ["deadbeef01"], keep: ["expired"] },
  { text: "Authorization: Bearer opaque-credential-77 failed", hide: ["opaque-credential-77"], keep: ["failed"] },
  { text: "Basic dXNlcjpwYXNz was refused", hide: ["dXNlcjpwYXNz"] },
  { text: "at https://admin:pa55word@ledger.example:8443/api", hide: ["admin:", "pa55word"], keep: ["ledger.example:8443/api"] },
  { text: "bad jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJlX3BhcnQ for request", hide: ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxMjM0In0", "c2lnbmF0dXJlX3BhcnQ"], keep: ["for request"] },
  { text: "key 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08 unknown", hide: ["9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"], keep: ["unknown"] },
  { text: "session opaque_51HcXkQ2eZvKYlo2CzN8rT4mPq7Wb3Lz invalid", hide: ["opaque_51HcXkQ2eZvKYlo2CzN8rT4mPq7Wb3Lz"], keep: ["invalid"] },
  { text: "customer grace.hopper+orders@navy.example not found", hide: ["grace.hopper", "navy.example"], keep: ["not found"] },
  { text: "call +65 9123 4567 or 6591234567", hide: ["9123 4567", "6591234567"] },
  { text: "card 4111 1111 1111 1111 and 4111-1111-1111-1111 and 4111111111111111 declined", hide: ["4111 1111", "4111-1111", "4111111111111111"], keep: ["declined"] },
];

const mustKeep: Case[] = [
  { text: "design=red is not a colour we stock", keep: ["design=red"] },
  { text: "author=Kim, assignee=Lee, monkey=banana", keep: ["author=Kim", "assignee=Lee", "monkey=banana"] },
  { text: "author: Kim at kim@shop.example", keep: ["author: Kim"], hide: ["kim@shop"] },
  { text: "signal: aborted after keyboard=uk", keep: ["signal: aborted", "keyboard=uk"] },
  { text: "tokens_used=12 of 40", keep: ["tokens_used=12 of 40"] },
  { text: "order 123456 seq 42 failed", keep: ["order 123456 seq 42 failed"] },
  { text: "fails for bb86646b-ac5f-42c0-a7e4-70c945127310", keep: ["bb86646b-ac5f-42c0-a7e4-70c945127310"] },
  { text: "order/bb86646b-ac5f-42c0-a7e4-70c945127310/lines refused", keep: ["order/bb86646b-ac5f-42c0-a7e4-70c945127310/lines refused"] },
  { text: "occurred_at 2026-12-01T09:54:09.123Z is late", keep: ["2026-12-01T09:54:09.123Z"] },
  { text: "business date 2026-12-01 closed at 2026-12-01 23:59:59+08:00", keep: ["2026-12-01", "2026-12-01 23:59:59+08:00"] },
  { text: "total 1234567.89 does not match 1,234,567.90", keep: ["1234567.89", "1,234,567.90"] },
  { text: "amount 12.50 refused with HTTP 503", keep: ["12.50", "503"] },
  { text: "page=2&limit=100", keep: ["page=2&limit=100"] },
  { text: "relation event_consumer_parked_open_idx does not exist", keep: ["event_consumer_parked_open_idx"] },
  { text: "GET https://ledger.example:8443/api/v2/journal returned 404", keep: ["https://ledger.example:8443/api/v2/journal returned 404"] },
  { text: "status: 401, retry_after: 30", keep: ["status: 401, retry_after: 30"] },
  { text: "sku=ABC-12345 not found", keep: ["sku=ABC-12345"] },
  { text: "timed out at 09:54:09 after 30000 ms", keep: ["09:54:09", "30000 ms"] },
];

describe("a handler's error text", () => {
  it("has enough cases: at least 30, half that must hide and half that must keep", () => {
    expect(mustHide.length + mustKeep.length).toBeGreaterThanOrEqual(30);
    expect(mustHide.length).toBeGreaterThanOrEqual(15);
    expect(mustKeep.length).toBeGreaterThanOrEqual(15);
  });

  it.each([...mustHide.map((c) => ["hides", c] as const), ...mustKeep.map((c) => ["keeps", c] as const)])("%s: %j", (_, c) => {
    const t = consumerErrorText(new Error(c.text));
    for (const s of c.hide ?? []) expect(t, t).not.toContain(s);
    for (const s of c.keep ?? []) expect(t, t).toContain(s);
  });

  it("works in time linear in its input: hostile 4,000-character texts take milliseconds", () => {
    const hostile = ["a".repeat(60) + " ".repeat(3_940), '"k":"'.repeat(800), "a1".repeat(2_000), "1-".repeat(2_000), "x@".repeat(2_000), "eyJ".repeat(1_300), "a=".repeat(2_000), "Bearer ".repeat(570)];
    for (const h of hostile) {
      const start = performance.now();
      for (let i = 0; i < 20; i++) consumerErrorText(new Error(h + "z".repeat(10_000)));
      expect(performance.now() - start, h.slice(0, 20)).toBeLessThan(500);
    }
  });
});
