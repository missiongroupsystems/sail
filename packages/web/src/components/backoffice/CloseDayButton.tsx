"use client";

import { Button } from "@sail/ui";

/** The end of day report's close button: offered only for an open day whose own report has loaded, and not while `blocked`. */
export function CloseDayButton({ state, blocked, onPress }: { state: "loading" | "open" | "closed"; blocked: boolean; onPress: () => void }) {
  return (
    <Button size="sm" variant="primary" onPress={onPress} isDisabled={blocked || state !== "open"} className="max-w-full whitespace-normal max-sm:grow">
      {/* The day is in the date field beside it. */}
      {state === "closed" ? "Business day closed" : "Close business day…"}
    </Button>
  );
}
