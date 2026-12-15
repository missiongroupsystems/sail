"use client";

import { useConfirm } from "@/components/backoffice/Confirm";
import { zodResolver } from "@hookform/resolvers/zod";
import { ALLERGENS, AllergenCodeSchema } from "@sail/shared";
import { Button, InlineError, MoneyField, Select, Sheet, TagsField, TogglePills, FieldsLocked } from "@sail/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Controller, useForm, useWatch } from "react-hook-form";
import { z } from "zod";
import { Warnings } from "@/components/backoffice/Warnings";
import { useAllProducts } from "@/components/backoffice/products";
import { groupDetail } from "@/components/backoffice/modifier-groups";
import { AttachedGroups } from "@/components/backoffice/AttachedGroups";
import { ORDER_TYPES, ORDER_TYPE_LABEL } from "@/components/backoffice/labels";
import { taxClassItems, useTaxClasses } from "@/components/backoffice/tax-classes";
import { RhfSelect, RhfSwitch, RhfTextField } from "@/components/forms/fields";
import { brandLeading, greyPill, greyPillAlert, SheetSection } from "@/components/office/parts";
import { applyServerErrors } from "@/components/office/server-errors";
import { ApiError, req } from "@/lib/api";
import type { Printer } from "@/components/backoffice/register";
import { api } from "@/lib/api.browser";
import type { Brand, Category, Outlet, PricesByOrderType, Product, ProductCreate } from "@/lib/api/types";
import { keys } from "@/lib/query";
import { categoryLabels } from "./ProductsView";
import { useFreshErrors } from "@/lib/fresh-errors";
import { useCan } from "@/lib/can";
import { courseItems, courseValue, defaultCoursePatch } from "@/components/backoffice/courses";
import { useCourseNames } from "@/components/backoffice/use-course-names";
import { useGuardedClose } from "@/components/backoffice/use-guarded-close";
import { printsToText, routedTags } from "@/components/backoffice/kitchen-routing";
import { GroupSheet, type GroupSheetState } from "../modifiers/ModifierGroupsView";
import { PhotoField, storedPhoto, type PhotoFieldProps, type PhotoValue } from "@/components/backoffice/PhotoField";

export type ProductSheetState = { mode: "create" } | { mode: "edit"; product: Product } | null;

/**
 * The product was saved and its photo then refused or not sent: the sheet stays on the saved product, with the save's
 * warnings and the register's reason for the photo (too large, say), so a retry is not blind.
 */
class PhotoNotSaved extends Error {
  constructor(
    readonly product: Product,
    readonly warnings: string[],
    readonly reason: string | null,
  ) {
    super(PHOTO_NOT_SAVED);
  }
}
const PHOTO_NOT_SAVED = "The product was saved, but its photo was not.";
const photoNotSaved = (reason: string | null) => (reason ? `${PHOTO_NOT_SAVED} ${reason}${/[.!?]$/.test(reason) ? "" : "."}` : PHOTO_NOT_SAVED);

const NONE = "__none__";
const ALLERGEN_OPTIONS = ALLERGENS.map((a) => ({ id: a.code, label: a.name }));
const cents = z.number().int().min(0, "Amounts cannot be negative");

const Schema = z.object({
  name: z.string().trim().min(1, "Enter a name"),
  sku: z.string(),
  kind: z.enum(["product", "component"]),
  kitchen_name: z.string(),
  description: z.string(),
  brand_id: z.string(),
  category_id: z.string(),
  price: cents.nullable().refine((v): boolean => v !== null, "Enter a base price"),
  prices: z.object({ dine_in: cents.nullable(), takeaway: cents.nullable(), pickup: cents.nullable(), delivery: cents.nullable() }),
  tags: z.array(z.string()),
  allergens: z.array(AllergenCodeSchema),
  tax_class_id: z.string(),
  has_deposit: z.boolean(),
  open_price: z.boolean(),
  modifier_group_ids: z.array(z.string()),
  /** The default course's number as stored (even beyond the list), or NO_COURSE. */
  course: z.string(),
});
type Values = z.infer<typeof Schema>;

function defaults(p: Product | null): Values {
  const by = p?.prices_by_order_type ?? {};
  return {
    name: p?.name ?? "",
    sku: p?.sku ?? "",
    kind: p?.kind ?? "product",
    kitchen_name: p?.kitchen_name ?? "",
    description: p?.description ?? "",
    brand_id: p?.brand_id ?? NONE,
    category_id: p?.category_id ?? NONE,
    price: p?.price ?? null,
    prices: { dine_in: by.dine_in ?? null, takeaway: by.takeaway ?? null, pickup: by.pickup ?? null, delivery: by.delivery ?? null },
    tags: p?.tags ?? [],
    allergens: p?.allergens ?? [],
    tax_class_id: p?.tax_class_id ?? NONE,
    has_deposit: p?.has_deposit ?? false,
    open_price: p?.open_price ?? false,
    modifier_group_ids: p?.modifier_group_ids ?? [],
    course: courseValue(p?.default_course_no),
  };
}

function toBody(v: Values, courseTouched: boolean): Omit<ProductCreate, "id"> {
  const by: PricesByOrderType = {};
  for (const t of ORDER_TYPES) {
    const value = v.prices[t];
    if (value !== null) by[t] = value;
  }
  return {
    name: v.name.trim(),
    sku: v.sku.trim() || null,
    kind: v.kind,
    kitchen_name: v.kitchen_name.trim() || null,
    description: v.description.trim() || null,
    brand_id: v.brand_id === NONE ? null : v.brand_id,
    category_id: v.category_id === NONE ? null : v.category_id,
    price: v.price ?? 0,
    prices_by_order_type: by,
    tags: v.tags,
    allergens: v.allergens,
    tax_class_id: v.tax_class_id === NONE ? null : v.tax_class_id,
    has_deposit: v.has_deposit,
    open_price: v.open_price,
    modifier_group_ids: v.modifier_group_ids,
    // Left out until the picker is touched, so a product saved as it was keeps its course, even one beyond the list.
    ...defaultCoursePatch(courseTouched ? v.course : undefined),
  };
}

/**
 * The small copy of a photo just saved, tried twice (each with its own key, so the second is really sent). One still not
 * kept (refused, or no answer) leaves the buttons on the photo itself: the person is not told, as the photo is saved,
 * but a developer sees why in the console.
 */
async function sendSmallCopy(productId: string, photo: string, blob: Blob) {
  let why: unknown;
  for (let i = 0; i < 2; i++) {
    try {
      const { error, response } = await api.PUT("/v1/products/{id}/image/small", { params: { path: { id: productId }, query: { photo } }, body: blob as unknown as string, bodySerializer: (b: unknown) => b as Blob, headers: { "content-type": blob.type, "idempotency-key": crypto.randomUUID() } });
      if (!error) return;
      why = `${response.status} ${JSON.stringify(error)}`;
    } catch (e) {
      why = e instanceof ApiError ? `${e.status} ${e.message}` : e;
    }
  }
  console.warn(`The small copy of product ${productId}'s photo was not saved: its POS buttons show the photo itself.`, why);
}

export function ProductSheet({ state, onClose, categories, brands, photoIO }: { state: ProductSheetState; onClose: () => void; categories: Category[]; brands: Brand[]; photoIO?: Pick<PhotoFieldProps, "open" | "save"> }) {
  const confirm = useConfirm();
  const qc = useQueryClient();
  // A product saved here whose photo then failed: the sheet goes on with it, so a retry changes it instead of adding another.
  const [saved, setSaved] = useState<Product | null>(null);
  // Kept apart from the save's error, which editing the form clears: the photo is still unsaved until it is sent. What
  // the sheet says, with the register's reason when it gave one; null while nothing failed.
  const [photoFailed, setPhotoFailed] = useState<string | null>(null);
  const product = saved ?? (state?.mode === "edit" ? state.product : null);
  // The form holds the stored course as stored, so names that arrive after the sheet opens only label the picker: they
  // never reset the form.
  const courses = useCourseNames(state !== null);
  const form = useForm<Values>({ resolver: zodResolver(Schema), defaultValues: defaults(product) });
  // Read while rendering, so the form tracks it. Dirty is against the stored value (not what showed), so a stored 5
  // with three names, picked as unset, is sent as null; picked back to what is stored, nothing is sent.
  const courseTouched = !!form.formState.dirtyFields.course;
  // A second product of the same name is allowed but said, rather than saved silently (live-test E-L15).
  const all = useAllProducts({ include_archived: "false" }, state !== null);
  const typedName = (useWatch({ control: form.control, name: "name" }) ?? "").trim();
  const sameName = typedName ? ((all.data ?? []).find((p) => p.id !== product?.id && p.name.trim().toLowerCase() === typedName.toLowerCase())?.name ?? null) : null;
  const [warnings, setWarnings] = useState<string[]>([]);
  // A modifier group made from here opens over this sheet and is attached once added.
  const [groupSheet, setGroupSheet] = useState<GroupSheetState>(null);
  // The photo is kept beside the form: a new crop is sent, or the stored one removed, once the product is saved.
  const [photo, setPhoto] = useState<PhotoValue>(() => storedPhoto(product?.image));
  const photoChanged = photo?.kind === "new" || (photo === null && !!product?.image);
  const reset = form.reset;
  useEffect(() => {
    if (state) {
      reset(defaults(state.mode === "edit" ? state.product : null));
      setPhoto(storedPhoto(state.mode === "edit" ? state.product.image : null));
      setSaved(null);
      setPhotoFailed(null);
      setWarnings([]);
      setGroupSheet(null);
    }
  }, [state, reset]);

  const groups = useQuery({
    queryKey: [...keys.modifierGroups, { includeArchived: false }],
    queryFn: () => req(api.GET("/v1/modifier-groups", { params: { query: { limit: 500 } } })).then((r) => r.data),
    enabled: state !== null,
    staleTime: 60_000,
  });
  // Kitchen printers route by tag: the sheet says where the product prints, as the register would send it.
  const printers = useQuery({
    queryKey: ["printers", { all: true }],
    queryFn: () => req(api.GET("/v1/printers", { params: { query: {} } })).then((r) => r.data.filter((p) => p.role === "kitchen")),
    enabled: state !== null,
    staleTime: 60_000,
  });
  const outletIds = [...new Set((printers.data ?? []).map((p) => p.outlet_id))];
  const outlets = useQuery({ queryKey: keys.outlets(false), queryFn: () => req(api.GET("/v1/outlets", { params: { query: {} } })).then((r) => r.data), enabled: outletIds.length > 1 });
  const tags = useWatch({ control: form.control, name: "tags" }) ?? [];
  const taxClasses = useTaxClasses(state !== null);
  const defaultClass = taxClasses.data?.find((c) => c.is_default);
  // How many options a group has and the first of them: what tells two groups with one name apart.
  const detail = useMemo(() => new Map((groups.data ?? []).map((g) => [g.id, groupDetail(g, (id) => all.byId.get(id)?.name)])), [groups.data, all.byId]);
  const catLabel = useMemo(() => categoryLabels(categories), [categories]);

  const settle = async (w: string[]) => {
    await qc.invalidateQueries({ queryKey: ["products"] });
    if (product) await qc.invalidateQueries({ queryKey: keys.product(product.id) });
    if (w.length) setWarnings(w);
    else onClose();
  };

  const save = useMutation<{ data: Product; warnings: string[] }, ApiError | PhotoNotSaved, { values: Values; courseTouched: boolean; dirty: boolean }>({
    mutationFn: async ({ values, courseTouched, dirty }) => {
      const body = toBody(values, courseTouched);
      // Only the photo changed: the product itself is not sent.
      const res = product && !dirty && photoChanged ? { data: product, warnings: [] } : product ? await req(api.PATCH("/v1/products/{id}", { params: { path: { id: product.id } }, body })) : await req(api.POST("/v1/products", { body }));
      try {
        if (photo?.kind === "new") {
          const { blob, small } = photo.saved;
          const put = await req(api.PUT("/v1/products/{id}/image", { params: { path: { id: res.data.id } }, body: blob as unknown as string, bodySerializer: (b: unknown) => b as Blob, headers: { "content-type": blob.type } }));
          // Its small copy for the POS buttons, named to the photo just saved. Without it (refused, or none made) the
          // buttons show the photo itself, so it does not hold up the save.
          const hash = put.data.image?.url.split("/").pop();
          if (small && hash) await sendSmallCopy(res.data.id, hash, small.blob);
        } else if (photo === null && product?.image) {
          await req(api.DELETE("/v1/products/{id}/image", { params: { path: { id: res.data.id } }, body: {} }));
        }
      } catch (e) {
        throw new PhotoNotSaved(res.data, res.warnings, e instanceof ApiError ? e.message : null);
      }
      return res;
    },
    onMutate: () => setPhotoFailed(null),
    onSuccess: (res) => settle(res.warnings),
    // A refusal that names a field shows under it; the message also stays at the foot of the form. The register names
    // the course `default_course_no`; the sheet's field is `course`.
    onError: async (e) => {
      if (!(e instanceof PhotoNotSaved)) return applyServerErrors(form.setError, e, Object.keys(form.getValues()), { default_course_no: "course" });
      // The product is saved: the sheet now shows it as saved, with the photo still to send.
      setSaved(e.product);
      setPhotoFailed(photoNotSaved(e.reason));
      if (e.warnings.length) setWarnings(e.warnings);
      reset(defaults(e.product));
      await qc.invalidateQueries({ queryKey: ["products"] });
      await qc.invalidateQueries({ queryKey: keys.product(e.product.id) });
    },
  });
  const archive = useMutation<{ data: Product; warnings: string[] }, ApiError, boolean>({
    mutationFn: (archived) => req(api.PATCH("/v1/products/{id}", { params: { path: { id: product!.id } }, body: { archived } })),
    onSuccess: (res) => settle(res.warnings),
  });
  const busy = save.isPending || archive.isPending;
  const close = useGuardedClose(confirm, form.formState.isDirty || photoChanged, onClose);

  const mayEdit = useCan("products.update");
  const mayAddGroup = useCan("modifier_groups.create");
  useFreshErrors(state, form.watch(), save, archive);
  return (
    <FieldsLocked locked={!mayEdit.ok}>
    <Sheet
      isOpen={state !== null}
      onOpenChange={(open) => !open && close()}
      isDismissable={!busy}
      title={product ? product.name : "New product"}
      description={product?.archived ? "Archived. Restore it to sell it again." : undefined}
      footer={
        <>
          {product && mayEdit.ok ? (
            <Button variant="secondary" onPress={() => (product.archived ? archive.mutate(false) : confirm.ask({ title: `Archive ${product.name}?`, body: "It stops showing on the POS and the guest menu at once. Past orders and reports keep it. You can restore it later.", confirmLabel: "Archive product", cancelLabel: "Keep the product", onConfirm: () => archive.mutate(true) }))} isPending={archive.isPending} isDisabled={save.isPending} className={`mr-auto ${product.archived ? greyPill : greyPillAlert}`}>
              {product.archived ? "Restore product" : "Archive product"}
            </Button>
          ) : null}
          <Button variant="secondary" className={greyPill} onPress={close} isDisabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="product-form" isPending={save.isPending} isDisabled={!mayEdit.ok || archive.isPending}>
            {product ? "Save changes" : "Add product"}
          </Button>
        </>
      }
    >
      <form id="product-form" noValidate onSubmit={form.handleSubmit((v) => save.mutate({ values: v, courseTouched, dirty: form.formState.isDirty }))} className="flex flex-col gap-7">
        <SheetSection title="Details">
          <PhotoField value={photo} onChange={setPhoto} isDisabled={!mayEdit.ok || busy} {...photoIO} />
          <div className="grid gap-4 sm:grid-cols-[1fr_180px]">
            <RhfTextField control={form.control} name="name" label="Name" isRequired placeholder="Iced tea" autoFocus={!product} description={sameName ? `Another product is already called ${sameName}. Two items of one name are hard to tell apart on the POS.` : undefined} />
            <RhfTextField control={form.control} name="sku" label="SKU" />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <RhfSelect
              control={form.control}
              name="kind"
              label="Kind"
              items={[
                { id: "product", label: "Product" },
                { id: "component", label: "Component", description: "Used inside other items, not sold alone." },
              ]}
            />
            <RhfTextField control={form.control} name="kitchen_name" label="Kitchen name" placeholder="Same as name" />
          </div>
          <RhfTextField control={form.control} name="description" label="Description for guests" multiline rows={2} />
          <Controller control={form.control} name="allergens" render={({ field }) => <TogglePills label="Allergens" options={ALLERGEN_OPTIONS} value={field.value} onChange={field.onChange} />} />
          <div className="grid gap-4 sm:grid-cols-2">
            {/* One brand has nothing to share a product across: the choice shows only when there are brands to tell apart. */}
            {brands.length > 1 ? <RhfSelect control={form.control} name="brand_id" label="Brand" items={[{ id: NONE, label: "Shared by all brands" }, ...brands.map((b) => ({ id: b.id, label: b.name, leading: brandLeading(b.logo_url) }))]} description="A shared product is on every brand's list." /> : null}
            <RhfSelect
              control={form.control}
              name="category_id"
              label="Category"
              items={[{ id: NONE, label: "No category" }, ...categories.filter((c) => !c.archived).map((c) => ({ id: c.id, label: catLabel.get(c.id) ?? c.name }))]}
            />
            {/* Only for a merchant with course names: otherwise there is nothing to choose. Unset, a product takes the
                course of its section; it can sit in several, so none is named. */}
            {courses.length ? <RhfSelect control={form.control} name="course" label="Course" items={courseItems(courses, "From its section")} placeholder="From its section" /> : null}
          </div>
        </SheetSection>

        <SheetSection title="Prices">
          <div className="grid gap-4">
            <Controller
              control={form.control}
              name="price"
              render={({ field, fieldState }) => <MoneyField ref={field.ref} name={field.name} label="Base price" isRequired value={field.value} onChange={field.onChange} onBlur={field.onBlur} isInvalid={!!fieldState.error} errorMessage={fieldState.error?.message} />}
            />
            <div className="grid grid-cols-2 gap-3">
              {ORDER_TYPES.map((t) => (
                <Controller
                  key={t}
                  control={form.control}
                  name={`prices.${t}`}
                  render={({ field, fieldState }) => (
                    <MoneyField ref={field.ref} name={field.name} label={ORDER_TYPE_LABEL[t]} value={field.value} onChange={field.onChange} onBlur={field.onBlur} placeholder="base" isInvalid={!!fieldState.error} errorMessage={fieldState.error?.message} />
                  )}
                />
              ))}
            </div>
          </div>
          <div className="grid gap-x-6 sm:grid-cols-2">
            <RhfSwitch control={form.control} name="open_price" description="Staff enter the price when they add the item.">
              Open price
            </RhfSwitch>
            <RhfSwitch control={form.control} name="has_deposit" description="Adds the container deposit from Pricing.">
              Deposit item
            </RhfSwitch>
          </div>
        </SheetSection>

        <SheetSection title="Tax">
          <RhfSelect
            control={form.control}
            name="tax_class_id"
            label="Tax class"
            items={[{ id: NONE, label: defaultClass ? `Default (${defaultClass.name})` : "Default" }, ...taxClassItems(taxClasses.data ?? [], product?.tax_class_id ?? null)]}
            className="sm:max-w-[360px]"
          />
        </SheetSection>

        <SheetSection title="Tags">
          <Controller control={form.control} name="tags" render={({ field }) => <TagsField aria-label="Tags" value={field.value} onChange={field.onChange} />} />
          <PrintsTo printers={printers.data ?? []} outlets={outlets.data ?? []} tags={tags} onAdd={mayEdit.ok ? (t) => form.setValue("tags", [...tags, t], { shouldDirty: true }) : undefined} />
        </SheetSection>

        <SheetSection flat title="Modifier groups">
          <Controller
            control={form.control}
            name="modifier_group_ids"
            render={({ field }) => {
              const ids = field.value;
              return (
                <div className="flex flex-col gap-3">
                  <AttachedGroups ids={ids} groups={groups.data ?? []} productName={(id) => all.byId.get(id)?.name} disabled={!mayEdit.ok} onChange={field.onChange} />
                  <div className="flex flex-wrap items-center gap-2">
                    <Select
                      aria-label="Attach a modifier group"
                      placeholder="Attach a modifier group…"
                      selectedKey={null}
                      onSelectionChange={(k) => k && !ids.includes(k) && field.onChange([...ids, k])}
                      items={(groups.data ?? []).filter((g) => !g.archived && !ids.includes(g.id)).map((g) => ({ id: g.id, label: g.name, description: detail.get(g.id) }))}
                      className="min-w-[200px] flex-1 sm:max-w-[360px]"
                    />
                    {mayEdit.ok && mayAddGroup.ok ? (
                      <Button variant="quiet" onPress={() => setGroupSheet({ mode: "create" })}>
                        New modifier group
                      </Button>
                    ) : null}
                  </div>
                </div>
              );
            }}
          />
        </SheetSection>

        <Warnings warnings={warnings} />
        {mayEdit.reason ? <p className="text-body text-ink-2">{mayEdit.reason}</p> : null}
        <InlineError error={photoFailed ?? (save.error instanceof PhotoNotSaved ? null : (save.error ?? archive.error))} />
      </form>
      {confirm.dialog}
      {/* Inside this sheet, so it stacks over it: Escape and the scrim close the new group's sheet alone. */}
      <GroupSheet nested state={groupSheet} groups={groups.data ?? []} onClose={() => setGroupSheet(null)} onCreated={(id) => form.setValue("modifier_group_ids", [...form.getValues("modifier_group_ids"), id], { shouldDirty: true })} />
    </Sheet>
    </FieldsLocked>
  );
}

/** Where the product's tags send it, by outlet when printers are at more than one, and the printers' tags to add. */
function PrintsTo({ printers, outlets, tags, onAdd }: { printers: Printer[]; outlets: Outlet[]; tags: string[]; onAdd?: (tag: string) => void }) {
  if (!printers.length) return null;
  const byOutlet = new Map<string, Printer[]>();
  for (const p of printers) byOutlet.set(p.outlet_id, [...(byOutlet.get(p.outlet_id) ?? []), p]);
  const names = (list: Printer[]) => printsToText(list, tags);
  const offered = routedTags(printers).filter((t) => !tags.includes(t));
  return (
    <div className="flex flex-col gap-2 text-[13px] text-ink-2">
      {byOutlet.size === 1 ? (
        <p>Prints to: {names(printers)}</p>
      ) : (
        <div>
          <p>Prints to:</p>
          <ul>
            {[...byOutlet].map(([id, list]) => (
              <li key={id}>
                {outlets.find((o) => o.id === id)?.name ?? "Another outlet"}: {names(list)}
              </li>
            ))}
          </ul>
        </div>
      )}
      {onAdd && offered.length ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span>Printer tags:</span>
          {offered.map((t) => (
            <Button key={t} size="sm" variant="secondary" className={greyPill} aria-label={`Add tag ${t}`} onPress={() => onAdd(t)}>
              {t}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
