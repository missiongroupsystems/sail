"use client";

import { Button, Icon } from "@sail/ui";
import { ArrowDown, ArrowUp, X } from "lucide-react";
import { useMemo } from "react";
import { groupDetail, sharedNames } from "./modifier-groups";

type Group = { id: string; name: string; archived?: boolean; options: { product_id: string; sort: number }[] };

/**
 * A product's attached modifier groups, in order, each with Move up, Move down and Remove. Where another group has the
 * same name, a quiet caption with its options tells the two apart; a long name truncates, and the caption gives way first, keeping enough to tell the two apart.
 */
export function AttachedGroups({ ids, groups, productName, disabled, onChange }: { ids: string[]; groups: Group[]; productName: (productId: string) => string | undefined; disabled: boolean; onChange: (ids: string[]) => void }) {
  const byId = useMemo(() => new Map(groups.map((g) => [g.id, g])), [groups]);
  const shared = useMemo(() => sharedNames(groups), [groups]);
  if (ids.length === 0) return null;
  const move = (i: number, d: -1 | 1) => {
    const next = [...ids];
    const j = i + d;
    if (j < 0 || j >= next.length) return;
    [next[i], next[j]] = [next[j]!, next[i]!];
    onChange(next);
  };
  return (
    <ol className="flex flex-col rounded-panel border border-rule">
      {ids.map((id, i) => {
        const group = byId.get(id);
        const name = group?.name ?? id;
        return (
          <li key={id} className="flex items-center gap-2 border-b border-rule-subtle py-1 pr-2 pl-4 last:border-b-0">
            <span className="w-6 shrink-0 text-[13px] text-ink-3 tabular">{i + 1}.</span>
            <span className="flex min-w-0 flex-1 items-baseline gap-2">
              <span className="min-w-0 truncate text-ink" title={name}>{name}</span>
              {/* Only where another group has the same name: otherwise the name says enough. */}
              {group && shared.has(id) ? <span className="min-w-[7rem] shrink-[999] truncate text-caption text-ink-2" title={groupDetail(group, productName)}>{groupDetail(group, productName)}</span> : null}
            </span>
            <Button variant="quiet" iconOnly aria-label="Move up" onPress={() => move(i, -1)} isDisabled={i === 0 || disabled}>
              <Icon icon={ArrowUp} size={16} />
            </Button>
            <Button variant="quiet" iconOnly aria-label="Move down" onPress={() => move(i, 1)} isDisabled={i === ids.length - 1 || disabled}>
              <Icon icon={ArrowDown} size={16} />
            </Button>
            <Button variant="quiet" iconOnly aria-label={`Remove ${group?.name ?? "group"}`} isDisabled={disabled} onPress={() => onChange(ids.filter((x) => x !== id))}>
              <Icon icon={X} size={16} />
            </Button>
          </li>
        );
      })}
    </ol>
  );
}
