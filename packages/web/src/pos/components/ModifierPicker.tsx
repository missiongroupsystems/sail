"use client";

import { useLocale } from "@sail/ui";
import { Check, Minus, Plus } from "lucide-react";
import { Icon } from "@sail/ui";
import { Button as AriaButton } from "react-aria-components";
import type { CompiledGroup, CompiledMenu, CompiledProduct, SnapshotLine } from "../api/types";

/** A chosen option and how many of it (1 unless its group allows an option more than once). */
export type Choice = { id: string; quantity: number };

/** Chosen options per group id. */
export type Selection = Record<string, Choice[]>;

/** How many choices a group holds: every unit counts, as the register counts them against the group's min and max. */
export const unitsIn = (choices: Choice[] | undefined) => (choices ?? []).reduce((n, c) => n + c.quantity, 0);

export type ChosenModifier = { group_id: string; product_id: string; name: string; price: number; quantity: number };

/** The groups in play: the product's own, plus child groups under chosen options (2 levels). */
export function activeGroups(menu: CompiledMenu, product: CompiledProduct, selection: Selection): { group: CompiledGroup; parent: { group: CompiledGroup; option: string } | null }[] {
  const out: { group: CompiledGroup; parent: { group: CompiledGroup; option: string } | null }[] = [];
  for (const gid of product.modifier_groups) {
    const g = menu.modifier_groups[gid];
    if (!g) continue;
    out.push({ group: g, parent: null });
    for (const { id: pid } of selection[gid] ?? []) {
      const opt = g.options.find((o) => o.product_id === pid);
      const child = opt?.child_group_id ? menu.modifier_groups[opt.child_group_id] : null;
      if (child) out.push({ group: child, parent: { group: g, option: pid } });
    }
  }
  // Required groups first.
  return out.sort((a, b) => Number(b.group.min_select > 0) - Number(a.group.min_select > 0));
}

/** "Choose 1 more: Spice level", or null when every minimum is met. */
export function unmetRequirement(menu: CompiledMenu, product: CompiledProduct, selection: Selection): string | null {
  for (const { group } of activeGroups(menu, product, selection)) {
    const n = unitsIn(selection[group.id]);
    if (n < group.min_select) return n === 0 ? `Choose ${group.min_select}: ${group.name}` : `Choose ${group.min_select - n} more: ${group.name}`;
  }
  return null;
}

export function toModifiers(menu: CompiledMenu, product: CompiledProduct, selection: Selection, opts: { clamp?: boolean } = {}): ChosenModifier[] {
  const out: ChosenModifier[] = [];
  for (const { group } of activeGroups(menu, product, selection)) {
    for (const { id: pid, quantity } of selection[group.id] ?? []) {
      const opt = group.options.find((o) => o.product_id === pid);
      // At most the option's maximum; once in a group that takes one choice (it has no − and +), as on the guest's phone.
      // `clamp: false` keeps the counts as selected, to compare with a saved line whose limits may have changed since.
      const most = opts.clamp === false ? Infinity : group.max_select === 1 ? 1 : group.max_per_modifier;
      if (opt) out.push({ group_id: group.id, product_id: pid, name: opt.name, price: opt.price, quantity: Math.max(1, Math.min(most, quantity)) });
    }
  }
  return out;
}

export function selectionFromLine(line: SnapshotLine): Selection {
  const sel: Selection = {};
  for (const m of line.modifiers) (sel[m.group_id] ??= []).push({ id: m.product_id, quantity: m.quantity });
  return sel;
}

/** Defaults the register marks `is_default` on required groups, so the common case is already filled (principle 6). */
export function defaultSelection(menu: CompiledMenu, product: CompiledProduct): Selection {
  const sel: Selection = {};
  for (const gid of product.modifier_groups) {
    const g = menu.modifier_groups[gid];
    if (!g || g.min_select === 0) continue;
    const d = g.options.filter((o) => o.is_default).slice(0, g.max_select ?? g.options.length);
    if (d.length) sel[gid] = d.map((o) => ({ id: o.product_id, quantity: 1 }));
  }
  return sel;
}

function ruleText(g: CompiledGroup): string {
  if (g.min_select > 0 && g.max_select === g.min_select) return `Choose ${g.min_select}`;
  if (g.min_select > 0 && g.max_select) return `Choose ${g.min_select} to ${g.max_select}`;
  if (g.min_select > 0) return `Choose at least ${g.min_select}`;
  if (g.max_select) return `Choose up to ${g.max_select}`;
  return "Optional";
}

/**
 * − and + on an option of a group that allows it more than once: the group's choices after the step, or null when the
 * step is at a limit (the option's most, the group's, or none of it left). At 0 the option is no longer chosen.
 */
export function stepChoices(cur: Choice[], g: Pick<CompiledGroup, "max_per_modifier" | "max_select">, pid: string, by: 1 | -1): Choice[] | null {
  if (by < 0 && !cur.some((c) => c.id === pid)) return null;
  const q = (cur.find((c) => c.id === pid)?.quantity ?? 0) + by;
  if (q > g.max_per_modifier || (by > 0 && g.max_select != null && unitsIn(cur) >= g.max_select)) return null;
  if (q <= 0) return cur.filter((c) => c.id !== pid);
  return cur.some((c) => c.id === pid) ? cur.map((c) => (c.id === pid ? { ...c, quantity: q } : c)) : [...cur, { id: pid, quantity: q }];
}

/** A tap on a counted option's name adds one, as + does (a tap chooses an option everywhere else on the sheet). */
export const tapOnName = (cur: Choice[], g: Pick<CompiledGroup, "max_per_modifier" | "max_select">, pid: string): Choice[] | null => stepChoices(cur, g, pid, 1);

export type ModifierPickerProps = {
  menu: CompiledMenu;
  product: CompiledProduct;
  selection: Selection;
  onChange: (selection: Selection) => void;
  isDisabled?: boolean;
};

const optionClass = (on: boolean) =>
  "rounded-tile bg-surface px-3.5 text-left text-[15px] text-ink outline-none transition-colors duration-[120ms] " +
  (on ? "font-medium shadow-[inset_0_0_0_2px_var(--ink)]" : "shadow-[inset_0_0_0_1px_var(--line-strong)]");

// At its limit a key is aria-disabled, not disabled, so a key that has focus keeps it (it then does nothing).
const stepKey =
  "press pos-touch flex size-11 shrink-0 items-center justify-center rounded-chip bg-surface-2 text-ink outline-none transition-colors duration-[120ms] " +
  "data-[pressed]:scale-[0.97] data-[pressed]:bg-surface-3 aria-disabled:text-ink-disabled aria-disabled:data-[pressed]:scale-100 aria-disabled:data-[pressed]:bg-surface-2 data-[disabled]:text-ink-disabled data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-2 data-[focus-visible]:outline-focus";

/**
 * Required groups first, "Choose 1" / "Choose up to 3", nested groups inline under their option. A group that allows
 * an option more than once (a box of four, a flavour up to four times) counts each option with − and +, within the
 * option's own maximum and the group's.
 */
export function ModifierPicker({ menu, product, selection, onChange, isDisabled }: ModifierPickerProps) {
  const { money } = useLocale();
  const groups = activeGroups(menu, product, selection);

  /** A deselected option takes its child group's choices with it. */
  const commit = (g: CompiledGroup, cur: Choice[], next: Choice[]) => {
    const out: Selection = { ...selection, [g.id]: next };
    for (const removed of cur.filter((x) => !next.some((n) => n.id === x.id))) {
      const child = g.options.find((o) => o.product_id === removed.id)?.child_group_id;
      if (child) delete out[child];
    }
    onChange(out);
  };

  const toggle = (g: CompiledGroup, pid: string) => {
    const cur = selection[g.id] ?? [];
    const on = cur.some((c) => c.id === pid);
    // A required single choice stays chosen when tapped again: it can only be changed for another (B notes).
    if (on && g.max_select === 1 && (g.min_select ?? 0) >= 1) return;
    if (on) return commit(g, cur, cur.filter((c) => c.id !== pid));
    if (g.max_select === 1) return commit(g, cur, [{ id: pid, quantity: 1 }]);
    if (g.max_select != null && unitsIn(cur) >= g.max_select) return;
    commit(g, cur, [...cur, { id: pid, quantity: 1 }]);
  };

  const step = (g: CompiledGroup, pid: string, by: 1 | -1) => {
    const cur = selection[g.id] ?? [];
    const next = stepChoices(cur, g, pid, by);
    if (next) commit(g, cur, next);
  };

  return (
    <div className="flex flex-col gap-5">
      {groups.map(({ group, parent }) => {
        const chosen = selection[group.id] ?? [];
        const units = unitsIn(chosen);
        const met = units >= group.min_select;
        const full = group.max_select != null && units >= group.max_select;
        const counted = group.max_per_modifier > 1 && group.max_select !== 1;
        return (
          <section key={group.id} className={parent ? "ml-4 border-l-2 border-rule pl-4" : ""} aria-label={group.name}>
            <header className="mb-2 flex items-baseline justify-between gap-2">
              <h3 className="text-[16px] font-medium text-ink">
                {group.name}
                {parent ? <span className="text-ink-2"> · for {parent.group.options.find((o) => o.product_id === parent.option)?.name}</span> : null}
              </h3>
              <span className={"text-[13px] " + (group.min_select > 0 && !met ? "rounded-chip bg-status-sent-tint px-2 py-0.5 font-medium text-status-sent" : "text-ink-3")}>{ruleText(group)}</span>
            </header>
            <div className={counted ? "grid grid-cols-2 gap-2" : "grid grid-cols-3 gap-2"}>
              {group.options.map((o) => {
                const q = chosen.find((c) => c.id === o.product_id)?.quantity ?? 0;
                const on = q > 0;
                if (counted) {
                  const atMost = q >= group.max_per_modifier || full;
                  return (
                    <div key={o.product_id} role="group" aria-label={o.name} className={"flex min-h-14 items-center gap-2 py-1.5 pr-1.5 " + optionClass(on)}>
                      {/* A tap on the name adds one, as a tap on an option chooses it elsewhere on the sheet; + does the same from a keyboard. */}
                      <span onClick={isDisabled ? undefined : () => { const next = tapOnName(chosen, group, o.product_id); if (next) commit(group, chosen, next); }} className="pos-touch flex min-w-0 flex-1 cursor-default flex-col self-stretch justify-center select-none">
                        <span className="leading-tight line-clamp-2 [overflow-wrap:normal]">{o.name}</span>
                        {o.price > 0 ? <span className="text-caption text-ink-2 tabular">{money(o.price, { signed: true })}</span> : null}
                      </span>
                      <AriaButton onPress={() => step(group, o.product_id, -1)} isDisabled={isDisabled} aria-disabled={!on || undefined} aria-label={`One fewer ${o.name}`} className={stepKey}>
                        <Icon icon={Minus} size={18} />
                      </AriaButton>
                      <output aria-live="polite" className={"min-w-6 text-center text-[17px] tabular " + (on ? "font-semibold text-ink" : "text-ink-3")}>
                        {q}
                      </output>
                      <AriaButton onPress={() => step(group, o.product_id, 1)} isDisabled={isDisabled} aria-disabled={atMost || undefined} aria-label={`One more ${o.name}`} className={stepKey}>
                        <Icon icon={Plus} size={18} />
                      </AriaButton>
                    </div>
                  );
                }
                return (
                  <AriaButton
                    key={o.product_id}
                    onPress={() => toggle(group, o.product_id)}
                    isDisabled={isDisabled || (!on && full && group.max_select !== 1)}
                    aria-pressed={on}
                    className={
                      "press pos-touch flex min-h-14 items-center justify-between gap-2 data-[pressed]:scale-[0.98] data-[disabled]:opacity-40 data-[focus-visible]:outline-2 data-[focus-visible]:outline-offset-2 data-[focus-visible]:outline-focus " +
                      optionClass(on) +
                      (on ? "" : " data-[hovered]:bg-surface-2")
                    }
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      {on ? <Icon icon={Check} size={16} className="shrink-0" /> : null}
                      <span className="leading-tight line-clamp-2 [overflow-wrap:normal]">{o.name}</span>
                    </span>
                    {o.price > 0 ? <span className={"shrink-0 text-caption tabular " + "text-ink-2"}>{money(o.price, { signed: true })}</span> : null}
                  </AriaButton>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}
