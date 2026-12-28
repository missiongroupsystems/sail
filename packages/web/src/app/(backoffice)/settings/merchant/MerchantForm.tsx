"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { ChevronRight } from "lucide-react";
import { Button, Icon, InlineError, TagsField, useLocale, type LocaleFormat, FieldsLocked } from "@sail/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod";
import { SheetSection } from "@/components/office/parts";
import { CourseList } from "@/components/backoffice/CourseList";
import { courseNamesError, courseNamesPatch, courseRefusal } from "@/components/backoffice/courses";
import { RhfSelect, RhfSwitch, RhfTextField } from "@/components/forms/fields";
import { req, type ApiError } from "@/lib/api";
import { api } from "@/lib/api.browser";
import type { Merchant, MerchantSettingsPatch } from "@/lib/api/types";
import { TIME_RE } from "@/lib/hours";
import { keys } from "@/lib/query";
import { useCan } from "@/lib/can";

/** Increments in the merchant's minor units, labelled in its currency. */
function roundingItems(money: LocaleFormat["money"]) {
  return [
    { id: "off", label: "Off", description: "Cash is taken to the smallest unit." },
    ...[5, 10, 50, 100].map((n) => ({ id: String(n), label: money(n, { dropZeroFraction: true }), description: `Round cash totals to the nearest ${money(n, { dropZeroFraction: true })}.` })),
  ];
}

function isLocale(tag: string): boolean {
  try {
    return Intl.getCanonicalLocales(tag).length === 1;
  } catch {
    return false;
  }
}

/** The form's rules. `merchantLocale` is the stored locale: course names are told apart in it, as the importer does. */
const schemaFor = (merchantLocale: () => string) => z.object({
  name: z.string().trim().min(1, "Enter the merchant's name"),
  tax_mode: z.enum(["inclusive", "exclusive"]),
  tax_rounding: z.enum(["per_line", "per_rate"]),
  cash_rounding_increment: z.string(),
  cash_denominations: z.array(z.number().int().positive()),
  /** Money text in the merchant's locale; parsed to minor units on save. */
  cash_variance_threshold: z.string(),
  tips_enabled: z.boolean(),
  business_day_cutoff: z.string().regex(TIME_RE, "Use 24-hour time, like 04:00"),
  locale: z.string().trim().refine(isLocale, "Enter a code like en-SG"),
  business_registration_label: z.string().trim().min(1, "Enter a label"),
  tax_registration_label: z.string().trim().min(1, "Enter a label"),
  receipt_footer: z.string(),
  course_names: z.array(z.string()).superRefine((names, ctx) => {
    const message = courseNamesError(names, merchantLocale());
    if (message) ctx.addIssue({ code: "custom", message });
  }),
});
type Values = z.infer<ReturnType<typeof schemaFor>>;

function toValues(m: Merchant, moneyText: LocaleFormat["moneyText"]): Values {
  return {
    name: m.name,
    tax_mode: m.settings.tax_mode,
    tax_rounding: m.settings.tax_rounding,
    cash_rounding_increment: m.settings.cash_rounding_increment ? String(m.settings.cash_rounding_increment) : "off",
    cash_denominations: m.settings.cash_denominations,
    cash_variance_threshold: moneyText(m.settings.cash_variance_threshold),
    tips_enabled: m.settings.tips_enabled,
    business_day_cutoff: m.settings.business_day_cutoff,
    locale: m.settings.locale,
    business_registration_label: m.settings.business_registration_label,
    tax_registration_label: m.settings.tax_registration_label,
    receipt_footer: m.settings.receipt_footer ?? "",
    // Absent (an older register) is courses off.
    course_names: m.settings.course_names ?? [],
  };
}

function toPatch(v: Values, varianceThreshold: number, storedCourses: string[]): MerchantSettingsPatch {
  return {
    name: v.name.trim(),
    tax_mode: v.tax_mode,
    tax_rounding: v.tax_rounding,
    cash_rounding_increment: v.cash_rounding_increment === "off" ? null : Number(v.cash_rounding_increment),
    cash_denominations: [...v.cash_denominations].sort((a, b) => b - a),
    cash_variance_threshold: varianceThreshold,
    tips_enabled: v.tips_enabled,
    business_day_cutoff: v.business_day_cutoff,
    locale: v.locale.trim(),
    business_registration_label: v.business_registration_label.trim(),
    tax_registration_label: v.tax_registration_label.trim(),
    receipt_footer: v.receipt_footer.trim() || null,
    ...courseNamesPatch(storedCourses, v.course_names),
  };
}

export function MerchantForm({ initialMerchant }: { initialMerchant: Merchant }) {
  const { clock, money, moneyText, parseMoney } = useLocale();
  const qc = useQueryClient();
  const router = useRouter();
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  // The settings are an Admin's: a role below reads them, with Save off and the reason (R new 1).
  const mayEdit = useCan("merchants.update_settings");
  const merchant = useQuery({ queryKey: keys.merchant, queryFn: () => req(api.GET("/v1/merchant")).then((r) => r.data), initialData: initialMerchant });
  const storedLocale = useRef(merchant.data.settings.locale);
  storedLocale.current = merchant.data.settings.locale;
  const schema = useMemo(() => schemaFor(() => storedLocale.current), []);
  const form = useForm<Values>({ resolver: zodResolver(schema), defaultValues: toValues(merchant.data, moneyText) });
  const reset = form.reset;
  useEffect(() => reset(toValues(merchant.data, moneyText)), [merchant.data, moneyText, reset]);
  // A field in Advanced with an error opens it, so the error shows and the focus can land on it.
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const advancedInvalid = !!form.formState.errors.tax_rounding;
  useEffect(() => {
    if (advancedInvalid) setAdvancedOpen(true);
  }, [advancedInvalid]);

  const save = useMutation<Merchant, ApiError, { body: MerchantSettingsPatch }>({
    mutationFn: async ({ body }) => (await req(api.PATCH("/v1/merchant/settings", { body }))).data,
    onSuccess: async (data) => {
      qc.setQueryData(keys.merchant, data);
      setSavedAt(new Date());
      router.refresh();
    },
  });
  // A refusal of the course list (a course still on unsent lines, say) is said beside the list, not at the foot.
  const courseError = courseRefusal(save.error, save.variables?.body.course_names !== undefined);

  return (
    <FieldsLocked locked={!mayEdit.ok}>
    <form
      noValidate
      onSubmit={form.handleSubmit((v) => {
        const varianceThreshold = parseMoney(v.cash_variance_threshold);
        if (typeof varianceThreshold !== "number" || varianceThreshold < 0) {
          form.setError("cash_variance_threshold", { message: "Enter an amount, like " + moneyText(500) });
          return;
        }
        save.mutate({ body: toPatch(v, varianceThreshold, merchant.data.settings.course_names ?? []) });
      }, (errors) => errors.tax_rounding && setAdvancedOpen(true))}
      className="flex max-w-[640px] flex-col gap-10"
    >
      {/* Said at the top as well as by Save: the form is long, and a Manager reads it before reaching the button. */}
      {mayEdit.reason ? <p className="-mb-6 text-body text-ink-2">{mayEdit.reason}</p> : null}
      <SheetSection title="Business">
        <RhfTextField control={form.control} name="name" label="Name" />
      </SheetSection>

      <SheetSection title="Tax" hint="Applies to every outlet. Orders already priced keep their tax.">
        <RhfSelect
          control={form.control}
          name="tax_mode"
          label="Tax mode"
          items={[
            { id: "inclusive", label: "Prices include tax", description: "Menu prices are what the guest pays." },
            { id: "exclusive", label: "Tax added at the bill", description: "Menu prices are before tax." },
          ]}
        />
        <p className="text-caption text-ink-2">
          Rates are set per tax class in{" "}
          <Link href="/settings/tax" className="text-ink underline underline-offset-4">
            Tax classes
          </Link>
          .
        </p>
        {/* Rarely changed, out of the way as the pricing rule's Exclusions are. */}
        <details className="group" open={advancedOpen} onToggle={(e) => setAdvancedOpen(e.currentTarget.open)}>
          <summary className="inline-flex min-h-8 cursor-default list-none items-center gap-1 rounded-[6px] text-[13px] text-ink-2 outline-none select-none hover:text-ink focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus [&::-webkit-details-marker]:hidden">
            <Icon icon={ChevronRight} size={14} className="transition-transform duration-[120ms] group-open:rotate-90" />
            Advanced
          </summary>
          <div className="flex flex-col gap-4 pt-2">
            <RhfSelect
              control={form.control}
              name="tax_rounding"
              label="Tax rounding"
              items={[
                { id: "per_line", label: "Per line", description: "Each line's tax is rounded, then added up." },
                { id: "per_rate", label: "Per rate", description: "Tax is rounded once for each rate on the bill." },
              ]}
            />
          </div>
        </details>
      </SheetSection>

      <SheetSection title="Money and language" hint={`Amounts are in ${merchant.data.settings.currency}, which cannot change once set.`}>
        <RhfTextField control={form.control} name="locale" label="Language and number format" placeholder="en-SG" className="sm:max-w-[240px]" />
      </SheetSection>

      <SheetSection title="Cash and day">
        <RhfSelect control={form.control} name="cash_rounding_increment" label="Cash rounding" items={roundingItems(money)} description="Card and other non-cash payments are never rounded." className="sm:max-w-[320px]" />
        <Controller
          control={form.control}
          name="cash_denominations"
          render={({ field, fieldState }) => (
            <TagsField
              label="Notes and coins at the register"
              placeholder="Type an amount, Enter"
              normalise={false}
              value={field.value.map(moneyText)}
              onChange={(texts) => {
                const values = texts.map(parseMoney);
                if (values.some((v) => typeof v !== "number" || v <= 0)) {
                  form.setError("cash_denominations", { message: "Enter each note or coin as an amount, like " + moneyText(500) });
                  return;
                }
                form.clearErrors("cash_denominations");
                field.onChange([...new Set(values as number[])].sort((a, b) => b - a));
              }}
              isInvalid={!!fieldState.error}
              errorMessage={fieldState.error?.message}
            />
          )}
        />
        <RhfTextField
          control={form.control}
          name="cash_variance_threshold"
          label="Ask for a reason when cash is off by more than"
          numeric
          className="sm:max-w-[360px]"
        />
        <RhfSwitch control={form.control} name="tips_enabled" description="Offered on the pay screen; shown on receipts and the Z-report.">
          Offer tips on the POS
        </RhfSwitch>
        <RhfTextField
          control={form.control}
          name="business_day_cutoff"
          label="Business day ends at"
          type="time"
          numeric
          description="Sales before this time count towards the day before: at 04:00, a sale at 1 am belongs to the evening it came from. Outlets can set their own."
          className="sm:max-w-[240px]"
        />
      </SheetSection>

      <SheetSection flat title="Courses">
        <Controller
          control={form.control}
          name="course_names"
          render={({ field, fieldState }) => (
            <CourseList
              names={field.value}
              onChange={(names) => {
                field.onChange(names);
                // The refusal was about the list as it was sent: once the list changes it no longer applies.
                if (courseError) save.reset();
              }}
              disabled={!mayEdit.ok}
              invalid={fieldState.error?.message}
              error={courseError}
            />
          )}
        />
      </SheetSection>

      {/* One line for the pair of labels, rather than the same sentence under each. */}
      <SheetSection title="Receipts" hint="The labels print before each outlet's registration numbers.">
        <div className="grid gap-4 sm:grid-cols-2">
          <RhfTextField control={form.control} name="business_registration_label" label="Business registration label" />
          <RhfTextField control={form.control} name="tax_registration_label" label="Tax registration label" />
        </div>
        <RhfTextField control={form.control} name="receipt_footer" label="Receipt footer" multiline rows={3} maxLength={2000} />
      </SheetSection>

      <InlineError error={courseError ? null : save.error} />

      <div className="flex flex-wrap items-center gap-4 border-t border-rule-subtle pt-6">
        <Button variant="primary" type="submit" isPending={save.isPending} isDisabled={!mayEdit.ok || (!form.formState.isDirty && !save.isError)}>
          Save changes
        </Button>
        {mayEdit.reason ? <span className="text-caption text-ink-2">{mayEdit.reason}</span> : null}
        {savedAt && !form.formState.isDirty ? <span className="text-caption text-ink-2">Saved · {clock(savedAt)}</span> : null}
      </div>
    </form>
    </FieldsLocked>
  );
}
