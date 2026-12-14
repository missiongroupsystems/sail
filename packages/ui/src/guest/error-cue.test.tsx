import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BrandButton, type BrandButtonVariant } from "./BrandButton";
import { ChoiceGroup, type ChoiceGroupProps } from "./ChoiceGroup";
import { RoundTimeline, type RoundStage } from "./RoundTimeline";

// A derived error red can sit close to the ink on a brand background, so error text carries the alert icon as well.
const ALERT = "lucide-triangle-alert";

describe("RoundTimeline: one alert mark on the rejected row", () => {
  it("is the X circle before \"Not accepted\" when the round is rejected, with no alert triangle beside the label", () => {
    const html = renderToStaticMarkup(<RoundTimeline stage="rejected" rejectReason="Kitchen closed" />);
    expect(html).not.toContain(ALERT);
    expect(html.match(/lucide-circle-x/g)).toHaveLength(1);
    expect(html.indexOf("lucide-circle-x")).toBeLessThan(html.indexOf("Not accepted"));
  });
  it.each<RoundStage>(["sent", "accepted", "preparing", "done"])("is not drawn when the round is %s", (stage) => {
    expect(renderToStaticMarkup(<RoundTimeline stage={stage} />)).not.toContain(ALERT);
  });
});

describe("BrandButton: the alert icon beside error text", () => {
  it("is drawn before the label of the destructive button", () => {
    const html = renderToStaticMarkup(<BrandButton variant="destructive">Remove</BrandButton>);
    expect(html.match(new RegExp(ALERT, "g"))).toHaveLength(1);
    expect(html.indexOf(ALERT)).toBeLessThan(html.indexOf("Remove"));
  });
  it.each<BrandButtonVariant>(["accent", "secondary", "outline", "quiet"])("is not drawn on the %s button", (variant) => {
    expect(renderToStaticMarkup(<BrandButton variant={variant}>Remove</BrandButton>)).not.toContain(ALERT);
  });
});

describe("ChoiceGroup: the alert icon beside the required-choice error", () => {
  const group: ChoiceGroupProps = { name: "Size", rule: "Choose 1", required: true, met: false, mode: "single", maxSelect: 1, maxPerOption: 1, options: [{ id: "s", name: "Small" }], value: [], onChange: () => {} };
  it("is drawn, hidden from screen readers, before the error text", () => {
    const html = renderToStaticMarkup(<ChoiceGroup {...group} errorMessage="Choose 1" />);
    expect(html.match(new RegExp(ALERT, "g"))).toHaveLength(1);
    expect(html).toMatch(new RegExp(`<svg[^>]*aria-hidden="true"[^>]*${ALERT}|<svg[^>]*${ALERT}[^>]*aria-hidden="true"`));
    expect(html.indexOf(ALERT)).toBeLessThan(html.indexOf("Choose 1"));
  });
  it("is not drawn while the rule is not an error", () => {
    expect(renderToStaticMarkup(<ChoiceGroup {...group} />)).not.toContain(ALERT);
    expect(renderToStaticMarkup(<ChoiceGroup {...group} met value={[{ id: "s", quantity: 1 }]} />)).not.toContain(ALERT);
  });
});
