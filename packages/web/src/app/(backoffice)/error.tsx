"use client";

import { Button, InlineError, PageHeader } from "@sail/ui";
import { ApiError } from "@/lib/api";

/**
 * A page could not load from the register, or failed in the browser. Says which, and what to do; the input (the URL) is
 * kept. A failure on the server carries a digest or is the register's own answer; one in the browser is neither, and is
 * not blamed on the register (it was, when Restore menu failed in the browser).
 */
export default function BackofficeError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const fromRegister = Boolean(error.digest) || error instanceof ApiError;
  return (
    <>
      <PageHeader title={fromRegister ? "The register did not reply" : "This page stopped working"} />
      <div className="flex max-w-[560px] flex-col items-start gap-4">
        <InlineError
          error={{
            message: process.env.NODE_ENV === "development" ? error.message : fromRegister ? "This page could not be loaded from the register." : "Something on this page failed in the browser.",
            remedy: fromRegister ? "Check that the API is running at the configured address, then try again." : "Try again. If it happens again, reload the page.",
          }}
        />
        <Button variant="primary" onPress={reset}>
          Try again
        </Button>
      </div>
    </>
  );
}
