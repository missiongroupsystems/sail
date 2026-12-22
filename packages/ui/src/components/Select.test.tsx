import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MultiSelect, Select } from "./Select";

const brand = (props: { isRequired?: boolean; isInvalid?: boolean }) =>
  renderToStaticMarkup(<Select label="Brand" errorMessage="Choose a brand" items={[{ id: "a", label: "House" }]} selectedKey={null} onSelectionChange={() => {}} {...props} />);

const trigger = (html: string) => html.match(/<button\b[^>]*>/)![0];

/** What a screen reader takes as the trigger's name: the text of the elements it is labelled by, aria-hidden parts left out. */
function triggerName(html: string): string {
  const ids = trigger(html).match(/aria-labelledby="([^"]+)"/)![1]!.split(" ");
  return ids
    .map((id) => {
      const m = html.match(new RegExp(`<(\\w+)[^>]*\\bid="${id}"[^>]*>(.*?)</\\1>(?=<button|<svg|$|<span class|<div)`));
      return (m?.[2] ?? "").replace(/<span aria-hidden="true"[^>]*>[^<]*<\/span>/g, "").replace(/<[^>]+>/g, "");
    })
    .join(" ");
}

describe("Select", () => {
  it("a required Select is heard as required: its trigger's name carries the label's Required, which it shows the same", () => {
    const html = brand({ isRequired: true });
    expect(triggerName(html)).toContain("Required");
    expect(html).toContain(" · Required");
    expect(triggerName(brand({}))).not.toContain("Required");
  });

  it("an invalid Select marks its trigger invalid, so it takes the red border of the other fields", () => {
    expect(trigger(brand({ isInvalid: true }))).toContain('data-invalid="true"');
    expect(trigger(brand({}))).not.toContain("data-invalid");
  });

  it("the closed trigger shows the chosen option's label, not its description, which belongs to the open list", () => {
    const html = renderToStaticMarkup(
      <Select
        label="Kind"
        items={[
          { id: "product", label: "Product", description: "Sold on its own" },
          { id: "component", label: "Component", description: "Used inside other items, not sold alone" },
        ]}
        selectedKey="component"
        onSelectionChange={() => {}}
      />,
    );
    const button = html.slice(html.indexOf("<button"), html.indexOf("</button>"));
    expect(button).toContain("Component");
    expect(button).not.toContain("Used inside other items");
  });

  describe("the closed trigger and an item's leading", () => {
    const items = [
      { id: "a", label: "Juniper Kitchen", leading: <img data-leading="" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="" /> },
      { id: "b", label: "Pebble Coffee" },
    ];
    const closed = (selectedKey: string | null) => {
      const html = renderToStaticMarkup(<Select label="Brand" items={items} selectedKey={selectedKey} onSelectionChange={() => {}} placeholder="Choose a brand" />);
      return html.slice(html.indexOf("<button"), html.indexOf("</button>"));
    };

    it("shows the chosen item's leading before its label", () => {
      const button = closed("a");
      expect(button).toContain("data-leading");
      expect(button.indexOf("data-leading")).toBeLessThan(button.indexOf("Juniper Kitchen"));
    });

    it("shows none when the chosen item has no leading, and none for the placeholder", () => {
      for (const key of ["b", null]) {
        const button = closed(key);
        expect(button).not.toContain("data-leading");
        expect(button).not.toContain("data-select-leading");
      }
      expect(closed(null)).toContain("Choose a brand");
    });
  });
});

describe("MultiSelect", () => {
  const long = "A category name that runs on well past the width of the toolbar";
  const html = renderToStaticMarkup(<MultiSelect aria-label="Category" text={long} items={[{ id: "a", label: long, checked: true }]} onToggle={() => {}} onClear={() => {}} />);

  it("the trigger keeps the toolbar's width: capped as wide as the search field, the text cut with an ellipsis", () => {
    expect(trigger(html)).toMatch(/max-w-\[150px\]/);
    expect(trigger(html)).toMatch(/xl:max-w-\[180px\]/);
    const value = html.match(/<span[^>]*>([^<]*)<\/span>/)!;
    expect(value[0]).toContain("truncate");
    // The whole text is still there, so the trigger's name carries it.
    expect(value[1]).toBe(long);
  });

  it("the chevron never gives up its room to a long name", () => {
    expect(html).toMatch(/<svg[^>]*class="[^"]*shrink-0/);
  });
});
