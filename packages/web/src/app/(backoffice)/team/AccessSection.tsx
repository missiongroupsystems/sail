"use client";

import { useConfirm } from "@/components/backoffice/Confirm";
import { Button, InlineError, TextField, useLocale } from "@sail/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { greyPillAlert, SheetSection } from "@/components/office/parts";
import { req, type ApiError } from "@/lib/api";
import { api } from "@/lib/api.browser";
import type { Staff } from "@/lib/api/types";
import { useSession } from "@/lib/session-context";
import { useFreshErrors } from "@/lib/fresh-errors";

type Shown = { kind: "link" | "pre_authorised"; email: string; url: string | null; emailed: boolean };

/** Admin only: whether this person can sign in to the back office, and the invite, reset and revoke actions. */
export function AccessSection({ staff, emailUnsaved }: { staff: Staff; emailUnsaved: boolean }) {
  const confirm = useConfirm();
  const { me } = useSession();
  const { stamp } = useLocale();
  const qc = useQueryClient();
  const [shown, setShown] = useState<Shown | null>(null);
  const [copied, setCopied] = useState(false);
  const key = ["staff", staff.id, "access"] as const;
  const access = useQuery({ queryKey: key, queryFn: () => req(api.GET("/v1/staff/{id}/access", { params: { path: { id: staff.id } } })).then((r) => r.data) });

  const act = useMutation<Shown | null, ApiError, "invite" | "reset" | "revoke">({
    mutationFn: async (action) => {
      const params = { params: { path: { id: staff.id } }, body: {} };
      if (action === "invite") return (await req(api.POST("/v1/staff/{id}/invite", params))).data;
      if (action === "reset") return (await req(api.POST("/v1/staff/{id}/password-reset", params))).data;
      await req(api.POST("/v1/staff/{id}/revoke-access", params));
      return null;
    },
    onSuccess: async (result) => {
      setShown(result);
      setCopied(false);
      await qc.invalidateQueries({ queryKey: key });
      await qc.invalidateQueries({ queryKey: ["staff"] });
    },
  });

  useFreshErrors(staff.id, null, act);
  const a = access.data;
  const local = a?.provider === "local";
  // With outgoing mail set up, a new link is also emailed; the sheet says where before and after.
  const offersLink = !!a && local && staff.active && (a.status === "active" || (!!staff.email && !emailUnsaved));
  const linkNote = shown?.url ? (shown.emailed ? `Emailed to ${shown.email}. ` : a?.email_links ? "We could not email it. Send it to them yourself. " : "Send it to them yourself. ") : "";
  const copy = async () => {
    if (!shown?.url) return;
    await navigator.clipboard.writeText(shown.url);
    setCopied(true);
  };

  return (
    <SheetSection title="Back-office access" hint={a && a.status !== "none" ? undefined : local ? `People sign in with their email and a password they set from a link ${a?.email_links ? "we email them" : "you give them"}.` : "People sign in through your organisation's identity provider."}>
      {a ? (
        <p className="text-[14px] text-ink-2">
          {a.status === "active"
            ? `Can sign in as ${a.email ?? "their email"}.`
            : a.status === "invited"
              ? a.link
                ? `Invited; the link works until ${stamp(a.link.expires_at)}.`
                : `Pre-authorised: they can sign in as ${a.email ?? "their email"}.`
              : "No back-office access."}
          {a.status === "active" && a.link?.kind === "reset" ? ` A reset link works until ${stamp(a.link.expires_at)}.` : ""}
        </p>
      ) : null}
      {shown?.url ? (
        <div className="flex flex-col gap-2">
          <TextField label="Link for this person (shown once)" value={shown.url} isReadOnly description={`${linkNote}Anyone with the link can set this person's password until it is used or expires.`} />
          <div>
            <Button variant="secondary" onPress={() => void copy()}>
              {copied ? "Copied" : "Copy link"}
            </Button>
          </div>
        </div>
      ) : null}
      {shown?.kind === "pre_authorised" ? <p className="text-ink">They can now sign in as {shown.email}.</p> : null}
      {a ? (
        <div className="flex flex-wrap items-center gap-2">
          {a.status !== "active" ? (
            <Button variant="secondary" onPress={() => act.mutate("invite")} isPending={act.isPending && act.variables === "invite"} isDisabled={!staff.email || emailUnsaved || !staff.active}>
              {a.status === "invited" && local ? "New invite link" : "Invite to the back office"}
            </Button>
          ) : null}
          {a.status === "active" && local ? (
            <Button variant="secondary" onPress={() => act.mutate("reset")} isPending={act.isPending && act.variables === "reset"} isDisabled={!staff.active}>
              Password reset link
            </Button>
          ) : null}
          {a.status !== "none" && staff.id !== me.id ? (
            <Button variant="secondary" className={greyPillAlert} onPress={() => confirm.ask({ title: `Revoke ${staff.name}'s access?`, body: "They are signed out of the back office at once and their open links stop working. Their staff record and PIN stay, and they can be invited again.", confirmLabel: "Revoke access", cancelLabel: "Keep access", onConfirm: () => act.mutate("revoke") })} isPending={act.isPending && act.variables === "revoke"}>
              Revoke access
            </Button>
          ) : null}
        </div>
      ) : null}
      {!staff.email || emailUnsaved ? <p className="text-[12.5px] text-ink-3">Save an email for this person to invite them.</p> : null}
      {a?.email_links && a.email && offersLink && !shown ? <p className="text-[12.5px] text-ink-3">We&rsquo;ll email the link to {a.email}.</p> : null}
      <InlineError error={act.error ?? access.error} />
      {confirm.dialog}
    </SheetSection>
  );
}
