import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ReactNode } from "react";
import { LocaleProvider } from "../lib/locale";
import type { Key } from "react-aria-components";
import { DataTable, reorderDropOperation } from "./DataTable";

const inLocale = (node: ReactNode) => <LocaleProvider settings={{ currency: "SGD", currencyExponent: 2, locale: "en-SG", timeZone: "Asia/Singapore" }}>{node}</LocaleProvider>;

const columns = [{ key: "name", header: "Name", isRowHeader: true, render: (r: { id: string; name: string }) => r.name }];
const rows = [{ id: "a", name: "Ada" }];

describe("DataTable before hydration", () => {
  it("server-rendered rows that open something say they are not interactive yet", () => {
    const html = renderToStaticMarkup(inLocale(<DataTable aria-label="Staff" columns={columns} rows={rows} rowKey={(r) => r.id} onRowAction={() => {}} />));
    expect(html).toContain('aria-disabled="true"');
    expect(html).toContain("Ada");
  });

  it("a table with no row action is not marked", () => {
    const html = renderToStaticMarkup(inLocale(<DataTable aria-label="Staff" columns={columns} rows={rows} rowKey={(r) => r.id} />));
    expect(html).not.toContain("aria-disabled");
  });
});

describe("DataTable rows put in order by dragging", () => {
  type R = { id: string; name: string; live: boolean };
  const list: R[] = [
    { id: "a", name: "Ada", live: true },
    { id: "b", name: "Bea", live: false },
    { id: "c", name: "Cy", live: true },
  ];
  const cols = [{ key: "name", header: "Name", isRowHeader: true, render: (r: R) => r.name }];
  const html = (extra: Partial<Parameters<typeof DataTable<R>>[0]> = {}) => renderToStaticMarkup(inLocale(<DataTable aria-label="Rules" columns={cols} rows={list} rowKey={(r) => r.id} rowLabel={(r) => r.name} {...extra} />));
  const handles = (markup: string) => [...markup.matchAll(/<button[^>]*data-reorder-handle[^>]*>/g)].map((m) => m[0]);

  it("a table that cannot be reordered has no handle column and no handles", () => {
    const markup = html();
    expect(handles(markup)).toEqual([]);
    expect(markup.match(/role="columnheader"/g)).toHaveLength(1);
    expect(markup).not.toContain("Reorder");
  });

  it("each row in the order has a handle named after it; a row outside the order has none", () => {
    const markup = html({ onReorder: () => {}, canReorderRow: (r) => r.live });
    expect(markup.match(/role="columnheader"/g)).toHaveLength(2);
    const found = handles(markup);
    expect(found.map((h) => /aria-label="([^"]+)"/.exec(h)?.[1])).toEqual(["Reorder Ada", "Reorder Cy"]);
  });

  it("handles are 44px at every width, and a table made to fit a phone keeps no least width there", () => {
    for (const h of handles(html({ onReorder: () => {} }))) expect(h).toMatch(/class="[^"]*\bsize-11\b/);
    expect(html()).toContain("--table-min:8rem");
    expect(html({ columns: [...cols, { key: "more", header: "More", hideBelow: "sm", render: () => "more" }] })).toContain("--table-min:0");
  });

  it("while a drop saves the handles say they are unavailable but are not disabled, so the focused one keeps the focus", () => {
    const saving = handles(html({ onReorder: () => {}, reorderDisabled: true }));
    expect(saving).toHaveLength(3);
    for (const h of saving) {
      expect(h).toContain('aria-disabled="true"');
      expect(h).not.toMatch(/\sdisabled(=|\s|>)/);
    }
    for (const h of handles(html({ onReorder: () => {} }))) expect(h).not.toContain("aria-disabled");
  });
});

describe("reorderDropOperation", () => {
  const movable = (key: Key) => key !== "b";
  const at = (key: string, dropPosition: "before" | "after" | "on") => ({ type: "item" as const, key, dropPosition });

  it("lands beside a row in the order", () => {
    expect(reorderDropOperation(at("a", "after"), { movable, disabled: false })).toBe("move");
    expect(reorderDropOperation(at("c", "before"), { movable, disabled: false })).toBe("move");
  });

  it("refuses every place beside a row outside the order", () => {
    for (const p of ["before", "after", "on"] as const) expect(reorderDropOperation(at("b", p), { movable, disabled: false })).toBe("cancel");
  });

  it("refuses every place while a drop saves", () => {
    expect(reorderDropOperation(at("a", "after"), { movable, disabled: true })).toBe("cancel");
    expect(reorderDropOperation({ type: "root" }, { movable, disabled: true })).toBe("cancel");
  });
});
