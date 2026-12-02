/**
 * The saved panel's warnings of one severity. The register sends each as "blocking: …" or "advisory: …"; the panel
 * shows each kind in its own box, without that machine word. A line with neither is advisory.
 */
export function ofSeverity(warnings: string[], severity: "blocking" | "advisory"): string[] {
  const kind = (w: string) => (w.startsWith("blocking: ") ? "blocking" : "advisory");
  return warnings.filter((w) => kind(w) === severity).map((w) => w.replace(/^(blocking|advisory): /, ""));
}
