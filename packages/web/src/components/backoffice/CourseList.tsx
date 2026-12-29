"use client";

import { MAX_COURSES } from "@sail/shared";
import { Button, Icon, InlineError, Menu, MenuItem, MenuTrigger, TextField, type InlineErrorSource } from "@sail/ui";
import { ChevronDown, Plus, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { addCourse, courseItems, NO_COURSE, removeLastCourse, renameCourse } from "./courses";

/**
 * The merchant's course names in serving order, edited by position: rename in place, add at the end and remove only the
 * last. A course is its position, so there is no reordering. An empty list is courses off.
 */
export function CourseList({ names, onChange, disabled, invalid, error }: { names: string[]; onChange: (names: string[]) => void; disabled: boolean; invalid?: string; error?: InlineErrorSource | null }) {
  const list = useRef<HTMLDivElement>(null);
  // Add course puts the focus in the new, empty field, ready for its name.
  const added = useRef<number | null>(null);
  useEffect(() => {
    if (added.current == null || names.length < added.current) return;
    list.current?.querySelector<HTMLInputElement>(`input[aria-label="Course ${added.current}"]`)?.focus();
    added.current = null;
  }, [names.length]);
  return (
    <div ref={list} className="flex flex-col gap-3">
      {names.length ? (
        <ol className="flex flex-col rounded-panel border border-rule">
          {names.map((name, i) => (
            <li key={i} className="flex items-center gap-2 border-b border-rule-subtle py-1.5 pr-2 pl-4 last:border-b-0">
              <span className="w-6 shrink-0 text-[13px] text-ink-3 tabular">{i + 1}.</span>
              <TextField aria-label={`Course ${i + 1}`} size="sm" value={name} onChange={(v) => onChange(renameCourse(names, i, v))} isDisabled={disabled} className="min-w-0 flex-1" />
              {/* Only the last goes: taking out one in the middle would move every course after it. */}
              {i === names.length - 1 ? (
                <Button variant="quiet" iconOnly aria-label={`Remove ${name || `course ${i + 1}`}`} onPress={() => onChange(removeLastCourse(names))} isDisabled={disabled}>
                  <Icon icon={X} size={16} />
                </Button>
              ) : (
                <span aria-hidden className="size-11 shrink-0" />
              )}
            </li>
          ))}
        </ol>
      ) : (
        <p className="text-body text-ink-2">Courses let staff send a table's food in stages, such as starters, then mains.</p>
      )}
      {invalid ? <p className="text-caption text-status-alert">{invalid}</p> : null}
      <InlineError error={error ?? null} />
      <Button
        onPress={() => {
          added.current = names.length + 1;
          onChange(addCourse(names));
        }}
        isDisabled={disabled || names.length >= MAX_COURSES} className="self-start">
        <Icon icon={Plus} size={16} /> Add course
      </Button>
    </div>
  );
}

/**
 * A menu section's default course, as a quiet menu button among the header's actions; nothing while the merchant has no
 * course names. Unset reads in the muted ink: as No course, or for a sub-section as the parent's course it takes.
 */
export function SectionCourseSelect({ sectionName, names, value, inherited, onChange, disabled }: { sectionName: string; names: string[]; value: string; /** The parent's course a sub-section takes while it has none of its own. */ inherited?: string | null; onChange: (pick: string) => void; disabled: boolean }) {
  const items = courseItems(names, inherited ? "Same as section" : undefined);
  if (!items.length) return null;
  const own = value === NO_COURSE ? undefined : names[Number(value) - 1];
  // A stored default beyond the list is none to the register and reads as unset, but nothing is ticked: choosing the
  // unset choice must still clear it.
  const selected = own || value === NO_COURSE ? [value] : [];
  // The name replaces the visible text for a screen reader, so it carries the value as well.
  const said = own ?? (inherited ? `Same as section, ${inherited}` : "No course");
  return (
    <MenuTrigger>
      <Button variant="quiet" size="sm" aria-label={`Course for ${sectionName}: ${said}`} isDisabled={disabled}>
        <span className={own ? undefined : "text-ink-3"}>{own ?? inherited ?? "No course"}</span>
        <Icon icon={ChevronDown} size={16} className="text-ink-3" />
      </Button>
      <Menu
        minWidth={200}
        selectionMode="single"
        disallowEmptySelection
        selectedKeys={selected}
        onSelectionChange={(keys) => {
          const [k] = keys === "all" ? [] : [...keys];
          if (k !== undefined) onChange(String(k));
        }}
      >
        {items.map((item) => (
          <MenuItem key={item.id} id={item.id} detail={item.id === NO_COURSE && inherited ? inherited : undefined}>
            {item.label}
          </MenuItem>
        ))}
      </Menu>
    </MenuTrigger>
  );
}
