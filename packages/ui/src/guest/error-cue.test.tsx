import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BrandButton, type BrandButtonVariant } from "./BrandButton";
import { RoundTimeline, type RoundStage } from "./RoundTimeline";

// A derived error red can sit close to the ink on a brand background, so error text carries the alert icon as well.
const ALERT = "lucide-triangle-alert";

describe("RoundTimeline: the alert icon beside error text", () => {
  it("is drawn before \"Not accepted\" when the round is rejected", () => {
    const html = renderToStaticMarkup(<RoundTimeline stage="rejected" rejectReason="Kitchen closed" />);
    expect(html.match(new RegExp(ALERT, "g"))).toHaveLength(1);
    expect(html.indexOf(ALERT)).toBeLessThan(html.indexOf("Not accepted"));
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
