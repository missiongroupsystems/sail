import { describe, expect, it } from "vitest";
import "../src/modules.js";
import { buildApp } from "../src/app.js";
import { buildToolCatalog, type ToolDef } from "../src/mcp/index.js";

/** lines.void's contract says when a reason is required: to void a sent line, as the register refuses one without it. */
describe("lines.void's reason in the contract", () => {
  it("is required to void a sent line, in the spec and in the tool an agent reads", async () => {
    const doc = (await (await buildApp().request("/openapi.json")).json()) as { paths: Record<string, Record<string, { operationId?: string; "x-sail"?: Record<string, unknown> }>> };
    const op = Object.values(doc.paths).flatMap((p) => Object.values(p)).find((o) => o.operationId === "lines.void")!;
    expect(op["x-sail"]).toMatchObject({ reason_required: true, reason_required_when: "to void a sent line" });
    const tool = buildToolCatalog(doc as never).find((t: ToolDef) => t.op === "lines.void")!;
    expect(tool.description).toContain("A reason is required to void a sent line.");
    expect(tool.description).not.toContain("A reason is required.");
  });
});
