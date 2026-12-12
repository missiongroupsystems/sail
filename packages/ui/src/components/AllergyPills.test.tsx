import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AllergyPills } from "./AllergyPills";

const pills = (html: string) => [...html.matchAll(/<span aria-hidden="true" class="([^"]*)">([^<]*)<\/span>/g)].map((m) => ({ cls: m[1]!, text: m[2]! }));

describe("AllergyPills", () => {
  it("shows a code not on the list as its own text, after the listed ones, and says it in the group's name", () => {
    const html = renderToStaticMarkup(<AllergyPills codes={["kiwi_fruit", "milk"]} />);
    expect(pills(html).map((p) => p.text)).toEqual(["Milk", "Kiwi fruit"]);
    expect(html).toContain('aria-label="Allergy: Milk, Kiwi fruit"');
  });

  it("is small by default; large (the kitchen display) at the modifier lines' size, larger again on a wide screen", () => {
    const small = pills(renderToStaticMarkup(<AllergyPills codes={["milk"]} tone="alert" />))[0]!.cls;
    expect(small).toContain("text-[11.5px]");
    const large = pills(renderToStaticMarkup(<AllergyPills codes={["milk"]} tone="alert" size="lg" />))[0]!.cls;
    expect(large).toContain("text-[14.5px]");
    expect(large).toContain("min-[1600px]:text-[17px]");
    expect(large).not.toContain("text-[11.5px]");
  });
});
