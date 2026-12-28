import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AllergyNote, AllergyPills } from "./AllergyPills";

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

  it("labelled: one chip that says the word, led by the warning sign where food is made", () => {
    const html = renderToStaticMarkup(<AllergyPills codes={["peanuts", "milk"]} tone="alert" size="lg" labelled />);
    expect(html).toContain('aria-label="Allergy: Peanuts, Milk"');
    expect(html.match(/rounded-chip/g)).toHaveLength(1);
    expect(html.replace(/<[^>]+>/g, "")).toBe("Allergy · Peanuts, Milk");
    expect(html).toContain("<svg");
    expect(html).toContain("text-status-alert");
  });

  it("labelled shows nothing for a line with no flags", () => {
    expect(renderToStaticMarkup(<AllergyPills codes={[]} labelled />)).toBe("");
  });

  it("a typed allergy note reads as the labelled chip does: the word, then the note as typed", () => {
    const html = renderToStaticMarkup(<AllergyNote note="no prawns" />);
    const chip = renderToStaticMarkup(<AllergyPills codes={["peanuts"]} tone="alert" size="lg" labelled />);
    expect(html.replace(/<[^>]+>/g, "")).toBe("Allergy · no prawns");
    expect(html).toContain('aria-label="Allergy: no prawns"');
    // The same chip, word for word in its classes.
    expect(html.replace(/no prawns/g, "X")).toBe(chip.replace(/Peanuts/g, "X"));
  });

  it("a note that already says allergy is shown in the same chip without the word added", () => {
    for (const note of ["Peanut allergy", "allergic to nuts", "Allergie: Sesam", "Nussallergie"]) {
      const html = renderToStaticMarkup(<AllergyNote note={note} />);
      expect(html.replace(/<[^>]+>/g, ""), note).toBe(note);
      expect(html, note).toContain(`aria-label="${note}"`);
      expect(html, note).toContain("text-status-alert");
      expect(html, note).toContain("lucide-triangle-alert");
    }
  });
});
