"use client";

import { useConfirm } from "@/components/backoffice/Confirm";
import { zodResolver } from "@hookform/resolvers/zod";
import { accentOnBackground, BACKGROUND_PROBLEM, backgroundAllowed, brandBackground, BrandLogo, Button, DataTable, EmptyState, fieldDescription, fieldError, fieldLabel, fieldWrap, InlineError, Sheet, StatusDot, Switch, type DataTableColumn, Pill, FieldsLocked } from "@sail/ui";
import { LOGO_HINT, LOGO_TYPES, logoFileProblem, logoUrlProblem } from "@sail/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useForm, type UseFormReturn } from "react-hook-form";
import { z } from "zod";
import { CellWithLogo, greyPill, greyPillAlert, SheetSection, TwoLine } from "@/components/office/parts";
import { applyServerErrors, serverFieldErrors } from "@/components/office/server-errors";
import { RhfTextField } from "@/components/forms/fields";
import { req, type ApiError } from "@/lib/api";
import { api } from "@/lib/api.browser";
import type { Brand } from "@/lib/api/types";
import { checkAccent, formatRatio, HEX_RE } from "@/lib/contrast";
import { keys } from "@/lib/query";
import { useFreshErrors } from "@/lib/fresh-errors";
import { useCan } from "@/lib/can";

type SheetState = { mode: "create" } | { mode: "edit"; brand: Brand } | null;

/** The form's rules; the logo and the background are checked only once they differ from the brand's own, so an old one never blocks a save. */
const schemaFor = (saved: { logo: string; background: string }) =>
  z.object({
    name: z.string().trim().min(1, "Enter a name"),
    accent_color: z.string().refine((v) => v === "" || HEX_RE.test(v), "Use a 6-digit hex colour, like #B4235E"),
    background_color: z
      .string()
      .refine((v) => v === "" || HEX_RE.test(v), "Use a 6-digit hex colour, like #F6F1E7")
      .refine((v) => !HEX_RE.test(v) || v.toUpperCase() === saved.background.toUpperCase() || backgroundAllowed(v), BACKGROUND_PROBLEM),
    /** A data URL (or an https address) of the logo; empty for none. */
    logo_url: z.string().superRefine((v, ctx) => {
      const problem = v && v !== saved.logo ? logoUrlProblem(v) : null;
      if (problem) ctx.addIssue({ code: "custom", message: problem });
    }),
  });
type Values = z.infer<ReturnType<typeof schemaFor>>;

function Swatch({ hex }: { hex: string | null }) {
  return (
    <span className="inline-flex items-center gap-2">
      <span aria-hidden className="inline-block size-4 rounded-full hairline" style={hex ? { background: hex, borderColor: hex } : undefined} />
      <span className="text-caption tabular">{hex ?? "Not set"}</span>
    </span>
  );
}

/**
 * The accent as the guest app draws it on the brand's page, for the list and the sheet alike. On a background it is
 * lost on (under 3:1) the ink takes its fill, so its own button text does not block the save.
 */
function judgeAccent(accent: string, background: string) {
  const check = HEX_RE.test(accent) ? checkAccent(accent) : null;
  const page = HEX_RE.test(background) && check ? brandBackground(background, check.hex) : null;
  const lost = page !== null && accentOnBackground(check!.hex, background)!.lost;
  return { check, page, lost, blocked: check !== null && !check.passes && !lost };
}

/** Button text contrast, said only when the accent fails it where the guest app draws it: a passing accent needs no line. */
function AccentProblem({ brand }: { brand: Brand }) {
  const { check, blocked } = judgeAccent(brand.accent_color ?? "", brand.background_color ?? "");
  if (!check || !blocked) return null;
  return <StatusDot status="alert" label={`Button text ${formatRatio(check.ratio)} · below 4.5:1`} />;
}

/** A hex colour: typed, or picked from the swatch beside it; empty for the default (clearing the text resets it). */
function ColourField({ form, name, label, picker, isDisabled }: { form: UseFormReturn<Values>; name: "accent_color" | "background_color"; label: string; picker: string; isDisabled: boolean }) {
  const hex = form.watch(name);
  return (
    <div className="flex items-end gap-3">
      <RhfTextField control={form.control} name={name} label={label} placeholder="Default" mono className="flex-1" />
      <label className="relative flex size-11 shrink-0 cursor-default items-center justify-center rounded-full hairline" style={{ background: HEX_RE.test(hex) ? hex : "var(--surface-2)" }}>
        <span className="sr-only">Pick {label.toLowerCase()}</span>
        <input type="color" disabled={isDisabled} value={HEX_RE.test(hex) ? hex : picker} onChange={(e) => form.setValue(name, e.target.value.toUpperCase(), { shouldDirty: true, shouldValidate: true })} className="absolute inset-0 size-full cursor-default opacity-0" />
      </label>
    </div>
  );
}

/**
 * The logo: chosen from a file, which is checked (type and size) before it is read, then kept in the form as a data URL.
 * Shown at a fixed size, with Remove beside it.
 */
function LogoField({ form, isDisabled }: { form: UseFormReturn<Values>; isDisabled: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const logo = form.watch("logo_url");
  const error = form.formState.errors.logo_url?.message;
  const set = (value: string) => form.setValue("logo_url", value, { shouldDirty: true, shouldValidate: true });
  const pick = (file: File | undefined) => {
    if (!file) return;
    const problem = logoFileProblem(file);
    if (problem) return form.setError("logo_url", { type: "file", message: problem });
    const reader = new FileReader();
    reader.onload = () => set(String(reader.result));
    reader.readAsDataURL(file);
  };
  return (
    <div role="group" aria-labelledby="brand-logo-label" className={fieldWrap}>
      <span id="brand-logo-label" className={fieldLabel}>
        Logo
      </span>
      <div className="flex flex-wrap items-center gap-3">
        {logo ? <BrandLogo src={logo} size={44} /> : null}
        <Button isDisabled={isDisabled} onPress={() => input.current?.click()}>
          {logo ? "Replace logo" : "Choose image"}
        </Button>
        {logo ? (
          <Button variant="quiet" isDisabled={isDisabled} onPress={() => set("")}>
            Remove logo
          </Button>
        ) : null}
      </div>
      <input
        ref={input}
        type="file"
        accept={LOGO_TYPES.join(",")}
        hidden
        disabled={isDisabled}
        aria-label="Logo file"
        onChange={(e) => {
          pick(e.target.files?.[0]);
          // The same file chosen again after a refusal is a new choice.
          e.target.value = "";
        }}
      />
      {error ? (
        <p role="alert" className={fieldError}>
          {error}
        </p>
      ) : (
        <p className={fieldDescription}>{LOGO_HINT}</p>
      )}
    </div>
  );
}

const columns: DataTableColumn<Brand>[] = [
  { key: "name", header: "Name", sortable: true, isRowHeader: true, width: "1.4fr", render: (b) => <TwoLine primary={b.archived ? <span className="inline-flex max-w-full flex-wrap items-center gap-x-2 gap-y-1"><CellWithLogo logo={b.logo_url}>{b.name}</CellWithLogo><Pill size="sm" tone="neutral">Archived</Pill></span> : <CellWithLogo logo={b.logo_url}>{b.name}</CellWithLogo>} /> },
  {
    key: "accent_color",
    header: "Accent",
    render: (b) => (
      <span className="inline-flex flex-wrap items-center gap-x-4 gap-y-1">
        <Swatch hex={b.accent_color} />
        <AccentProblem brand={b} />
      </span>
    ),
  },
];

export function BrandsView({ initialBrands }: { initialBrands: Brand[] }) {
  const canCreate = useCan("brands.create");
  const [showArchived, setShowArchived] = useState(false);
  const [sheet, setSheet] = useState<SheetState>(null);
  const brands = useQuery({
    queryKey: keys.brands(true),
    queryFn: () => req(api.GET("/v1/brands", { params: { query: { include_archived: "true" } } })).then((r) => r.data),
    initialData: initialBrands,
  });
  const rows = brands.data.filter((b) => showArchived || !b.archived);
  // Each brand's outlets: an outlet belongs to one brand, so the list says where a brand trades.
  const outlets = useQuery({ queryKey: keys.outlets(false), queryFn: () => req(api.GET("/v1/outlets", { params: { query: {} } })).then((r) => r.data) });
  const outletsOf = (brandId: string) => (outlets.data ?? []).filter((o) => o.brand_id === brandId).map((o) => o.name);
  const withOutlets: DataTableColumn<Brand>[] = [
    columns[0]!,
    { key: "outlets", header: "Outlets", width: "1.6fr", render: (b) => (outlets.data ? <span className="text-ink-2">{outletsOf(b.id).join(", ") || "No outlets yet"}</span> : <span className="text-ink-3">…</span>) },
    ...columns.slice(1),
  ];

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-[14px] text-ink-2">
          {rows.length} {rows.length === 1 ? "brand" : "brands"}
        </p>
        <div className="flex flex-wrap items-center gap-4">
          <Switch isSelected={showArchived} onChange={setShowArchived} className="min-h-11 py-0">
            Show archived
          </Switch>
          {canCreate.ok ? (
            <Button size="sm" variant="primary" onPress={() => setSheet({ mode: "create" })}>
            Add brand
          </Button>
          ) : null}
        </div>
      </div>
      <DataTable
        aria-label="Brands"
        columns={withOutlets}
        rows={rows}
        rowKey={(b) => b.id}
        defaultSort={{ column: "name", direction: "ascending" }}
        onRowAction={(b) => setSheet({ mode: "edit", brand: b })}
        rowClassName={(b) => (b.archived ? "text-ink-2" : undefined)}
        emptyState={<EmptyState variant="centred" title="No brands yet" hint="Select Add brand to create the first one." />}
      />
      <BrandSheet state={sheet} onClose={() => setSheet(null)} />
    </>
  );
}

function BrandSheet({ state, onClose }: { state: SheetState; onClose: () => void }) {
  const confirm = useConfirm();
  const qc = useQueryClient();
  const router = useRouter();
  const brand = state?.mode === "edit" ? state.brand : null;
  const saved = useRef({ logo: "", background: "" });
  saved.current = { logo: brand?.logo_url ?? "", background: brand?.background_color ?? "" };
  const form = useForm<Values>({ resolver: (values, context, options) => zodResolver(schemaFor(saved.current))(values, context, options), defaultValues: { name: brand?.name ?? "", accent_color: brand?.accent_color ?? "", background_color: brand?.background_color ?? "", logo_url: brand?.logo_url ?? "" } });
  const reset = form.reset;
  useEffect(() => {
    if (state) {
      const b = state.mode === "edit" ? state.brand : null;
      reset({ name: b?.name ?? "", accent_color: b?.accent_color ?? "", background_color: b?.background_color ?? "", logo_url: b?.logo_url ?? "" });
    }
  }, [state, reset]);

  const background = form.watch("background_color");
  const { check, page, lost, blocked } = judgeAccent(form.watch("accent_color"), background);

  const settle = async () => {
    await qc.invalidateQueries({ queryKey: ["brands"] });
    router.refresh();
    onClose();
  };

  const save = useMutation<Brand, ApiError, Values>({
    mutationFn: async (v) => {
      // The logo goes only when it changed: it can be large, and an unchanged one is already the brand's.
      const logoChanged = brand ? v.logo_url !== (brand.logo_url ?? "") : v.logo_url !== "";
      const body = { name: v.name.trim(), accent_color: v.accent_color ? v.accent_color.toUpperCase() : null, background_color: v.background_color ? v.background_color.toUpperCase() : null, ...(logoChanged && { logo_url: v.logo_url || null }) };
      const res = brand ? await req(api.PATCH("/v1/brands/{id}", { params: { path: { id: brand.id } }, body })) : await req(api.POST("/v1/brands", { body }));
      return res.data;
    },
    onSuccess: settle,
    // A refusal that names a field shows under it, and only there.
    onError: (e) => applyServerErrors(form.setError, e, Object.keys(form.getValues())),
  });
  const archive = useMutation<Brand, ApiError, boolean>({
    mutationFn: async (archived) => (await req(api.PATCH("/v1/brands/{id}", { params: { path: { id: brand!.id } }, body: { archived } }))).data,
    onSuccess: settle,
  });
  const busy = save.isPending || archive.isPending;
  const onField = serverFieldErrors(save.error).some((e) => e.field in form.getValues());

  const mayEdit = useCan("brands.update");
  useFreshErrors(state, form.watch(), save, archive);
  return (
    <FieldsLocked locked={!mayEdit.ok}>
    <Sheet
      isOpen={state !== null}
      onOpenChange={(open) => !open && onClose()}
      isDismissable={!busy}
      title={brand ? brand.name : "New brand"}
      description={brand?.archived ? "Archived" : "The accent appears on chips here and on buttons in the guest app."}
      footer={
        <>
          {brand && mayEdit.ok ? (
            <Button variant="secondary" onPress={() => (brand.archived ? archive.mutate(false) : confirm.ask({ title: `Archive ${brand.name}?`, body: "It leaves the brand lists. Past orders and reports keep it. You can restore it later.", confirmLabel: "Archive brand", cancelLabel: "Keep the brand", onConfirm: () => archive.mutate(true) }))} isPending={archive.isPending} isDisabled={save.isPending} className={`mr-auto ${brand.archived ? greyPill : greyPillAlert}`}>
              {brand.archived ? "Restore brand" : "Archive brand"}
            </Button>
          ) : null}
          <Button variant="secondary" className={greyPill} onPress={onClose} isDisabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="brand-form" isPending={save.isPending} isDisabled={!mayEdit.ok || archive.isPending || blocked}>
            {blocked ? "Fix the accent to save" : brand ? "Save changes" : "Add brand"}
          </Button>
        </>
      }
    >
      <form id="brand-form" noValidate onSubmit={form.handleSubmit((v) => save.mutate(v))} className="flex flex-col gap-8">
        <SheetSection>
          <RhfTextField control={form.control} name="name" label="Name" placeholder="Brand name" autoFocus={!brand} />
          <ColourField form={form} name="background_color" label="Background colour" picker="#FFFFFF" isDisabled={!mayEdit.ok} />
          <ColourField form={form} name="accent_color" label="Accent colour" picker="#5B4CD6" isDisabled={!mayEdit.ok} />
          {check ? (
            <div className="flex flex-col gap-3 rounded-panel bg-surface-2 px-4 py-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span className="text-body">
                  {lost ? (
                    <StatusDot status="sent" label={`Lost on this background (${formatRatio(accentOnBackground(check.hex, background)!.ratio)}). The guest app uses the text colour instead.`} />
                  ) : !check.passes ? (
                    <StatusDot status="alert" label={`Contrast ${formatRatio(check.ratio)} for button text. Below 4.5:1.`} />
                  ) : (
                    <StatusDot status="paid" label={`Contrast ${formatRatio(check.ratio)} with ${check.textOn} text. Passes 4.5:1.`} />
                  )}
                </span>
                <span
                  aria-hidden
                  data-accent-preview
                  className="inline-flex min-h-9 max-sm:min-h-11 items-center rounded-full px-3 text-caption hairline"
                  style={page ? { background: page.style["--brand-accent"], color: page.style["--on-brand-accent"] } : { background: check.hex, color: check.textOn === "white" ? "#FFFFFF" : "#0D0D0D" }}
                >
                  Add to order
                </span>
              </div>
              {check.suggestion ? (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <span className="text-caption text-ink-2">
                    A {check.suggestion.direction} variant passes: <span className="font-mono text-ink">{check.suggestion.hex}</span> at {formatRatio(check.suggestion.ratio)} with{" "}
                    {check.suggestion.textOn} text.
                  </span>
                  <Button isDisabled={!mayEdit.ok} onPress={() => form.setValue("accent_color", check.suggestion!.hex, { shouldDirty: true, shouldValidate: true })}>
                    Use {check.suggestion.hex}
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}
          <LogoField form={form} isDisabled={!mayEdit.ok} />
        </SheetSection>
        {mayEdit.reason ? <p className="text-body text-ink-2">{mayEdit.reason}</p> : null}
        <InlineError error={(onField ? null : save.error) ?? archive.error} />
      </form>
      {confirm.dialog}
    </Sheet>
    </FieldsLocked>
  );
}
