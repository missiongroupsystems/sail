import { LinkButton } from "@sail/ui";

export const metadata = { title: "Forgotten your password?" };

/**
 * A forgotten back-office password (A P11). There is no self-service reset, so a reset link comes from a person: an Admin of the
 * business, or, when the owner is the only Admin, whoever runs the server (docs/self-hosting.md#a-forgotten-password: the
 * command is there, not on this page). The page asks
 * for nothing, so it says nothing about which emails have a login.
 */
export default function ForgotPasswordPage() {
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="font-heading text-[24px] leading-[1.25] font-semibold tracking-[-0.02em] text-ink">Forgotten your password?</h1>
        <p className="mt-2 text-[14px] leading-5 text-ink-2">A reset link comes from a person. It works once, for 24 hours.</p>
      </div>
      <ol className="flex flex-col gap-4 text-[14px] leading-5">
        <li>
          <p className="font-medium text-ink">Ask an Admin of your business</p>
          <p className="mt-1 text-ink-2">In Team, they choose you and make a Password reset link for you.</p>
        </li>
        <li>
          <p className="font-medium text-ink">If you are the only Admin</p>
          <p className="mt-1 text-ink-2">Ask whoever set up this system for a reset link.</p>
        </li>
      </ol>
      <LinkButton href="/login" variant="secondary" className="w-full">
        Back to sign in
      </LinkButton>
    </div>
  );
}
