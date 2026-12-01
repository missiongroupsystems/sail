import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { allocateByShares, allocateLargestRemainder, changedPrice, currencyExponent, formatMoney, isCurrencyCode, parseMoney, percentOfCents, roundCash, sumCents } from "./money.js";

describe("allocateLargestRemainder", () => {
  it("splits evenly with ties going to earlier parts", () => {
    expect(allocateLargestRemainder(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(allocateLargestRemainder(101, [1, 1, 1])).toEqual([34, 34, 33]);
    expect(allocateLargestRemainder(2, [1, 1, 1])).toEqual([1, 1, 0]);
  });
  it("is proportional to weights", () => {
    expect(allocateLargestRemainder(1000, [8000, 12000])).toEqual([400, 600]);
    expect(allocateLargestRemainder(1680, [8000, 12000])).toEqual([672, 1008]);
  });
  it("handles negative totals by sign", () => {
    expect(allocateLargestRemainder(-100, [1, 1, 1])).toEqual([-34, -33, -33]);
  });
  it("treats all-zero weights as even", () => {
    expect(allocateLargestRemainder(5, [0, 0])).toEqual([3, 2]);
  });
  it("gives zero-weight parts nothing when others have weight", () => {
    expect(allocateLargestRemainder(5, [0, 1])).toEqual([0, 5]);
  });
  it("rejects non-integer totals and negative weights", () => {
    expect(() => allocateLargestRemainder(1.5, [1])).toThrow(TypeError);
    expect(() => allocateLargestRemainder(1, [-1])).toThrow(RangeError);
    expect(() => allocateLargestRemainder(1, [])).toThrow(RangeError);
    expect(allocateLargestRemainder(0, [])).toEqual([]);
  });
  it("property: parts always sum to the total and are within 1 cent of the exact share", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -5_000_000, max: 5_000_000 }),
        fc.array(fc.integer({ min: 0, max: 100_000 }), { minLength: 1, maxLength: 40 }),
        (total, weights) => {
          const parts = allocateLargestRemainder(total, weights);
          expect(parts).toHaveLength(weights.length);
          expect(sumCents(parts)).toBe(total);
          const sum = weights.reduce((a, b) => a + b, 0) || weights.length;
          const eff = weights.every((w) => w === 0) ? weights.map(() => 1) : weights;
          for (let i = 0; i < parts.length; i++) {
            const exact = (Math.abs(total) * eff[i]!) / sum;
            expect(Math.abs(Math.abs(parts[i]!) - exact)).toBeLessThan(1 + 1e-9);
            if (total >= 0) expect(parts[i]!).toBeGreaterThanOrEqual(0);
            else expect(parts[i]!).toBeLessThanOrEqual(0);
          }
        },
      ),
      { numRuns: 2000 },
    );
  });
  it("property: deterministic for identical inputs", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 1_000_000 }), fc.array(fc.nat(1000), { minLength: 1, maxLength: 20 }), (t, w) => {
        expect(allocateLargestRemainder(t, w)).toEqual(allocateLargestRemainder(t, [...w]));
      }),
    );
  });
});

/** Exact references in BigInt, for amounts whose products pass 2^53 (an IDR or VND order). */
function exactAllocate(total: number, weights: number[]): number[] {
  const t = BigInt(Math.abs(total));
  const w = weights.map(BigInt);
  const sum = w.reduce((a, b) => a + b, 0n);
  const eff = sum === 0n ? w.map(() => 1n) : w;
  const den = sum === 0n ? BigInt(w.length) : sum;
  const parts = eff.map((x) => (t * x) / den);
  const rem = eff.map((x) => (t * x) % den);
  let left = t - parts.reduce((a, b) => a + b, 0n);
  const order = eff.map((_, i) => i).sort((a, b) => (rem[b]! > rem[a]! ? 1 : rem[b]! < rem[a]! ? -1 : a - b));
  for (const i of order) if (left > 0n) (parts[i]! += 1n), (left -= 1n);
  return parts.map((x) => (total < 0 ? -Number(x) : Number(x)));
}
const exactPercent = (amount: number, bps: number) => {
  const n = BigInt(Math.abs(amount)) * BigInt(bps);
  const q = n / 10_000n + (((n % 10_000n) * 2n >= 10_000n) ? 1n : 0n);
  return amount < 0 ? -Number(q) : Number(q);
};

describe("exact arithmetic for large amounts", () => {
  const big = fc.integer({ min: 0, max: 1_000_000_000_000_000 });
  it("property: allocation is exact when amount × weight passes 2^53", () => {
    fc.assert(fc.property(fc.integer({ min: -1_000_000_000_000_000, max: 1_000_000_000_000_000 }), fc.array(big, { minLength: 1, maxLength: 6 }), (total, weights) => {
      expect(allocateLargestRemainder(total, weights)).toEqual(exactAllocate(total, weights));
    }), { numRuns: 3000 });
  });
  it("property: a percentage is exact when amount × bps passes 2^53", () => {
    fc.assert(fc.property(fc.integer({ min: -Number.MAX_SAFE_INTEGER, max: Number.MAX_SAFE_INTEGER }), fc.integer({ min: 0, max: 100_000 }), (amount, bps) => {
      expect(percentOfCents(amount, bps)).toBe(exactPercent(amount, bps));
    }), { numRuns: 5000 });
    expect(percentOfCents(9_007_199_254_740_991, 2000)).toBe(1_801_439_850_948_198);
  });
});

describe("allocateByShares", () => {
  it("splits a $66.00 bottle three ways", () => {
    expect(allocateByShares(6600, [{ num: 1, den: 3 }, { num: 1, den: 3 }, { num: 1, den: 3 }])).toEqual([2200, 2200, 2200]);
    expect(allocateByShares(6601, [{ num: 1, den: 3 }, { num: 1, den: 3 }, { num: 1, den: 3 }])).toEqual([2201, 2200, 2200]);
  });
  it("handles mixed denominators", () => {
    expect(allocateByShares(1000, [{ num: 1, den: 2 }, { num: 1, den: 4 }, { num: 1, den: 4 }])).toEqual([500, 250, 250]);
  });
});

describe("percentOfCents", () => {
  it("rounds half up", () => {
    expect(percentOfCents(16800, 1000)).toBe(1680);
    expect(percentOfCents(1005, 1000)).toBe(101); // 100.5 → 101
    expect(percentOfCents(1004, 1000)).toBe(100);
    expect(percentOfCents(-1005, 1000)).toBe(-101);
  });
});

describe("roundCash", () => {
  it("rounds to the nearest 5 cents, halves up", () => {
    expect(roundCash(4316, 5)).toEqual({ rounded: 4315, roundingCents: -1 });
    expect(roundCash(4318, 5)).toEqual({ rounded: 4320, roundingCents: 2 });
    expect(roundCash(4315, 5)).toEqual({ rounded: 4315, roundingCents: 0 });
    expect(roundCash(1, 10)).toEqual({ rounded: 0, roundingCents: -1 });
    expect(roundCash(5, 10)).toEqual({ rounded: 10, roundingCents: 5 });
  });
  it("increment 1 is a no-op", () => {
    expect(roundCash(4316, 1)).toEqual({ rounded: 4316, roundingCents: 0 });
  });
  it("property: rounding never moves more than half an increment", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 10_000_000 }), fc.constantFrom(5, 10, 50), (amt, inc) => {
        const { rounded, roundingCents } = roundCash(amt, inc);
        expect(rounded % inc).toBe(0);
        expect(Math.abs(roundingCents) * 2).toBeLessThanOrEqual(inc);
        expect(rounded - amt).toBe(roundingCents);
      }),
    );
  });
});

describe("currencyExponent", () => {
  it("follows ISO 4217", () => {
    expect(currencyExponent("SGD")).toBe(2);
    expect(currencyExponent("EUR")).toBe(2);
    expect(currencyExponent("JPY")).toBe(0);
    expect(currencyExponent("KWD")).toBe(3);
    expect(currencyExponent("IQD")).toBe(3);
  });
  it("rejects unknown codes", () => {
    expect(() => currencyExponent("XYZ")).toThrow(RangeError);
    expect(() => currencyExponent("eur")).toThrow(RangeError);
  });
});

describe("formatMoney", () => {
  it("formats in the given currency and locale with a true minus sign", () => {
    expect(formatMoney(1600, { currency: "SGD", locale: "en-SG" })).toBe("$16.00");
    expect(formatMoney(-160, { currency: "SGD", locale: "en-SG" })).toBe("−$1.60");
    expect(formatMoney(0, { currency: "SGD", locale: "en-SG" })).toBe("$0.00");
    expect(formatMoney(1650, { currency: "EUR", locale: "de-DE" })).toBe("16,50\u00a0€");
    expect(formatMoney(1600, { currency: "JPY", locale: "ja-JP" })).toBe("￥1,600");
    expect(formatMoney(1234, { currency: "KWD", locale: "en-KW" })).toBe("KWD\u00a01.234");
    expect(formatMoney(5, { currency: "USD", locale: "en-US" }, { sign: "always" })).toBe("+$0.05");
  });
  it("keeps large amounts exact", () => {
    expect(formatMoney(9_007_199_254_740_991, { currency: "USD", locale: "en-US" })).toBe("$90,071,992,547,409.91");
  });
});

describe("parseMoney", () => {
  it("reads the locale's separators into minor units", () => {
    expect(parseMoney("16.50", { currency: "SGD", locale: "en-SG" })).toBe(1650);
    expect(parseMoney("$1,234.5", { currency: "USD", locale: "en-US" })).toBe(123450);
    expect(parseMoney("1.234,56 €", { currency: "EUR", locale: "de-DE" })).toBe(123456);
    expect(parseMoney("CHF 1’234.05", { currency: "CHF", locale: "de-CH" })).toBe(123405);
    expect(parseMoney("￥1,600", { currency: "JPY", locale: "ja-JP" })).toBe(1600);
    expect(parseMoney("1.234", { currency: "KWD", locale: "en-KW" })).toBe(1234);
    expect(parseMoney("−2.00", { currency: "SGD", locale: "en-SG" })).toBe(-200);
  });
  it("refuses more decimals than the currency has, and text that is not an amount", () => {
    expect(() => parseMoney("16.5", { currency: "JPY", locale: "ja-JP" })).toThrow(RangeError);
    expect(() => parseMoney("1.2345", { currency: "KWD", locale: "en-KW" })).toThrow(RangeError);
    expect(() => parseMoney("abc", { currency: "EUR", locale: "de-DE" })).toThrow(RangeError);
    // The other decimal mark reads one way where it cannot be a digit group (A P19); a group-sized tail stays a group.
    expect(parseMoney("16.50", { currency: "EUR", locale: "de-DE" })).toBe(1650);
    expect(parseMoney("3,40", { currency: "EUR", locale: "en-IE" })).toBe(340);
    expect(parseMoney("3,4", { currency: "EUR", locale: "en-IE" })).toBe(340);
    expect(parseMoney("1,500", { currency: "EUR", locale: "en-IE" })).toBe(150_000);
    expect(parseMoney("1.500", { currency: "EUR", locale: "de-DE" })).toBe(150_000);
    expect(() => parseMoney("1,50", { currency: "JPY", locale: "ja-JP" })).toThrow(RangeError);
    expect(() => parseMoney("1,234,5", { currency: "EUR", locale: "en-IE" })).toThrow(RangeError);
    expect(() => parseMoney("1,2345.00", { currency: "USD", locale: "en-US" })).toThrow(RangeError);
    expect(parseMoney("12,34,567.00", { currency: "INR", locale: "en-IN" })).toBe(123_456_700);
    // Only a sign, spaces, the currency's symbol or its code may surround the number.
    for (const junk of ["1-2", "5e2", "12abc", "1 2 3", "12 EUR"]) expect(() => parseMoney(junk, { currency: "USD", locale: "en-US" })).toThrow(RangeError);
    expect(parseMoney("12 USD", { currency: "USD", locale: "en-US" })).toBe(1200);
    expect(parseMoney("1 234,50 kr", { currency: "SEK", locale: "sv-SE" })).toBe(123_450);
  });
  it("property: parsing what formatMoney prints returns the amount", () => {
    const money = fc.constantFrom({ currency: "SGD", locale: "en-SG" }, { currency: "EUR", locale: "de-DE" }, { currency: "JPY", locale: "ja-JP" }, { currency: "KWD", locale: "en-KW" }, { currency: "CHF", locale: "de-CH" }, { currency: "EUR", locale: "fr-FR" }, { currency: "INR", locale: "en-IN" }, { currency: "SEK", locale: "sv-SE" }, { currency: "USD", locale: "en-US" });
    fc.assert(fc.property(fc.integer({ min: -10_000_000, max: 10_000_000 }), money, (amount, m) => parseMoney(formatMoney(amount, m), m) === amount));
  });
  it("reads Arabic-Indic and other native digits and separators as the locale writes them, and Latin digits with either set", () => {
    // 2.125 KWD is 2125 fils, however it is written: the regression was "2٫125" read as 2125 KWD.
    expect(parseMoney("٢٫١٢٥", { currency: "KWD", locale: "ar-KW" })).toBe(2125);
    expect(parseMoney("2٫125", { currency: "KWD", locale: "ar-KW" })).toBe(2125);
    expect(parseMoney("2.125", { currency: "KWD", locale: "ar-KW" })).toBe(2125);
    expect(parseMoney("١٬٥٠٠٫٠٠٠", { currency: "KWD", locale: "ar-KW" })).toBe(1_500_000);
    expect(parseMoney("1,500", { currency: "KWD", locale: "ar-KW" })).toBe(1_500_000);
    expect(parseMoney("‏٢٫١٢٥ د.ك.‏", { currency: "KWD", locale: "ar-KW" })).toBe(2125);
    expect(parseMoney("۲٫۱۲۵", { currency: "KWD", locale: "fa-IR" })).toBe(2125);
    expect(parseMoney("२.५०", { currency: "INR", locale: "mr-IN" })).toBe(250);
    expect(() => parseMoney("2٫125.5", { currency: "KWD", locale: "ar-KW" })).toThrow(RangeError);
  });
  it("groups digits only the way the locale does", () => {
    expect(() => parseMoney("1,00,000", { currency: "USD", locale: "en-US" })).toThrow(RangeError);
    expect(() => parseMoney("12,34,567", { currency: "USD", locale: "en-US" })).toThrow(RangeError);
    expect(parseMoney("1,00,000", { currency: "INR", locale: "en-IN" })).toBe(10_000_000);
  });
  it("property: parse(format(x)) is x for every locale and currency, native digit systems and 0, 2 and 3 decimals included", () => {
    const locales = [
      "en-US", "en-GB", "en-SG", "en-IE", "en-IN", "en-KW", "en-ZA", "en-CH", "de-DE", "de-CH", "de-AT", "fr-FR", "fr-CH", "fr-CA", "it-IT", "es-ES", "es-MX", "pt-BR", "pt-PT", "nl-NL",
      "sv-SE", "nb-NO", "da-DK", "fi-FI", "pl-PL", "cs-CZ", "ru-RU", "uk-UA", "tr-TR", "el-GR", "he-IL", "id-ID", "ms-MY", "vi-VN", "th-TH", "th-TH-u-nu-thai", "ja-JP", "zh-CN", "zh-TW",
      "ko-KR", "hi-IN", "hi-IN-u-nu-deva", "mr-IN", "ne-NP", "bn-BD", "my-MM", "ar-KW", "ar-SA", "ar-EG", "ar-AE", "ar-MA", "ar-DZ", "fa-IR", "ps-AF", "ur-PK", "ckb-IQ",
    ];
    const currencies = ["SGD", "USD", "EUR", "JPY", "KRW", "VND", "IDR", "KWD", "BHD", "OMR", "JOD", "TND", "INR", "CHF", "SEK", "GBP", "SAR", "AED", "IRR", "THB", "CLP", "CLF"].filter(isCurrencyCode);
    fc.assert(
      fc.property(fc.constantFrom(...locales), fc.constantFrom(...currencies), fc.oneof(fc.integer({ min: -10_000_000, max: 10_000_000 }), fc.constantFrom(0, 1, -1, 999, 1000, 2_147_483_648, Number.MAX_SAFE_INTEGER, -Number.MAX_SAFE_INTEGER)), (locale, currency, amount) => {
        const m = { currency, locale };
        expect(parseMoney(formatMoney(amount, m), m)).toBe(amount);
        expect(parseMoney(formatMoney(amount, m, { sign: "always" }), m)).toBe(amount);
      }),
      { numRuns: 5000 },
    );
    // Every pair at least once, at an amount with every digit and a group.
    for (const locale of locales) for (const currency of currencies) expect(parseMoney(formatMoney(-123_456_789, { currency, locale }), { currency, locale })).toBe(-123_456_789);
  });
});

describe("roundCash in minor units", () => {
  it("rounds CHF to 0.05, SEK to 1 krona, JPY to 10 yen and KWD to 5 fils", () => {
    expect(roundCash(1234, 5)).toEqual({ rounded: 1235, roundingCents: 1 });
    expect(roundCash(1232, 5)).toEqual({ rounded: 1230, roundingCents: -2 });
    expect(roundCash(12_349, 100)).toEqual({ rounded: 12_300, roundingCents: -49 });
    expect(roundCash(12_350, 100)).toEqual({ rounded: 12_400, roundingCents: 50 });
    expect(roundCash(1234, 10)).toEqual({ rounded: 1230, roundingCents: -4 });
    expect(roundCash(1_002, 5)).toEqual({ rounded: 1_000, roundingCents: -2 });
  });
});

describe("changedPrice (bulk price edit)", () => {
  it("lowers by a negative percentage and raises by a positive one, halves rounded up", () => {
    expect(changedPrice(480, { kind: "percent", bps: -500 })).toBe(456);
    expect(changedPrice(480, { kind: "percent", bps: 500 })).toBe(504);
    expect(changedPrice(1250, { kind: "percent", bps: -500 })).toBe(1188);
    expect(changedPrice(1250, { kind: "percent", bps: 250 })).toBe(1281);
    expect(changedPrice(999, { kind: "percent", bps: -3333 })).toBe(666);
  });
  it("never goes below zero", () => {
    expect(changedPrice(480, { kind: "percent", bps: -10_000 })).toBe(0);
    expect(changedPrice(480, { kind: "percent", bps: -25_000 })).toBe(0);
    expect(changedPrice(480, { kind: "add", amount: -500 })).toBe(0);
    expect(changedPrice(0, { kind: "percent", bps: 500 })).toBe(0);
  });
  it("adds a signed amount and sets one price", () => {
    expect(changedPrice(480, { kind: "add", amount: -30 })).toBe(450);
    expect(changedPrice(480, { kind: "add", amount: 20 })).toBe(500);
    expect(changedPrice(480, { kind: "set", price: 1200 })).toBe(1200);
  });
  it("moves a price the way the percentage's sign says, and never further than the percentage", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 100_000_000 }), fc.integer({ min: -9_999, max: 100_000 }).filter((b) => b !== 0), (price, bps) => {
        const after = changedPrice(price, { kind: "percent", bps });
        if (bps < 0) expect(after).toBeLessThanOrEqual(price);
        else expect(after).toBeGreaterThanOrEqual(price);
        expect(Math.abs(after - price * (1 + bps / 10_000))).toBeLessThanOrEqual(0.5 + 1e-6 * price);
      }),
    );
  });
});
