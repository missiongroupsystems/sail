"use client";

import { useEffect, useState } from "react";
import { LocaleProvider, Tile } from "@sail/ui";

// Catalogue tiles at their full 136px with prices too long to share their row with "3 left", in three currencies, in
// every combination of an approval, a required choice and the stock state, beside a short price for comparison. Only
// in the test extension's build: tests/tile-prices.extension.spec.ts measures them. With ?grid=catalogue the tiles sit in
// the POS catalogue's grid instead (136px, or at most 900px wide cells of 120px and up), so turning the iPad narrows them.
const currencies = [
  { key: "usd", settings: { currency: "USD", currencyExponent: 2, locale: "en-US", timeZone: "UTC" }, price: 123450 },
  { key: "idr", settings: { currency: "IDR", currencyExponent: 0, locale: "id-ID", timeZone: "UTC" }, price: 45000 },
  { key: "vnd", settings: { currency: "VND", currencyExponent: 0, locale: "vi-VN", timeZone: "UTC" }, price: 125000 },
  { key: "short", settings: { currency: "USD", currencyExponent: 2, locale: "en-US", timeZone: "UTC" }, price: 1600 },
];
const cases = currencies.flatMap((c) => [false, true].flatMap((approval) => [false, true].flatMap((choice) => (["plenty", "low", "sold"] as const).map((stock) => ({ c, approval, choice, stock })))));

export default function TilePrices() {
  const [catalogue, setCatalogue] = useState(false);
  useEffect(() => setCatalogue(new URLSearchParams(window.location.search).get("grid") === "catalogue"), []);
  return (
    <div data-grid={catalogue ? "catalogue" : "fixed"} className={catalogue ? "grid grid-cols-[repeat(auto-fill,136px)] content-start gap-4 p-4 max-[900px]:grid-cols-[repeat(auto-fill,minmax(120px,1fr))] max-[900px]:gap-3" : "grid grid-cols-[repeat(6,136px)] gap-3 p-4"}>
      {cases.map(({ c, approval, choice, stock }) => (
        <div key={`${c.key}-${approval}-${choice}-${stock}`} data-tile={`${c.key}|${approval ? "approval" : "-"}|${choice ? "choice" : "-"}|${stock}`} className={catalogue ? "" : "w-[136px]"}>
          <LocaleProvider settings={c.settings}>
            <Tile label="Laksa lemak" priceCents={c.price} colour="olive" onPress={() => undefined} capRemaining={stock === "low" ? 3 : null} soldOut={stock === "sold"} needsChoice={choice} restrictedTo={approval ? "Manager" : null} />
          </LocaleProvider>
        </div>
      ))}
    </div>
  );
}
