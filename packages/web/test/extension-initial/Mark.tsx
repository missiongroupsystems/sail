"use client";

/** The brand's mark, a client component of its own: it must reach the back office only, never the guest app. */
export default function Mark({ size }: { size: number }) {
  return <svg width={size} height={size} data-mark="quay-client-mark" />;
}
