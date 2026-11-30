"use client";

import { MAX_COURSES } from "@sail/shared";
import { Button, Icon, InlineError, Select, TextField, type InlineErrorSource } from "@sail/ui";
import { ArrowDown, ArrowUp, Plus, X } from "lucide-react";
import { addCourse, courseItems, moveCourse, removeLastCourse, renameCourse } from "./courses";

/**
 * The merchant's course names in serving order, edited by position like the attached modifier groups: rename in place,
 * Move up and Move down, and remove only the last (a course is its position). An empty list is courses off.
 */
export function CourseList({ names, onChange, disabled, invalid, error }: { names: string[]; onChange: (names: string[]) => void; disabled: boolean; invalid?: string; error?: InlineErrorSource | null }) {
  return (
    <div className="flex flex-col gap-3">
      {names.length ? (
        <ol className="flex flex-col rounded-panel border border-rule">
          {names.map((name, i) => (
            <li key={i} className="flex items-center gap-2 border-b border-rule-subtle py-1.5 pr-2 pl-4 last:border-b-0">
              <span className="w-6 shrink-0 text-[13px] text-ink-3 tabular">{i + 1}.</span>
              <TextField aria-label={`Course ${i + 1}`} size="sm" value={name} onChange={(v) => onChange(renameCourse(names, i, v))} isDisabled={disabled} className="min-w-0 flex-1" />
              <Button variant="quiet" iconOnly aria-label={`Move ${name || `course ${i + 1}`} up`} onPress={() => onChange(moveCourse(names, i, -1))} isDisabled={i === 0 || disabled}>
                <Icon icon={ArrowUp} size={16} />
              </Button>
              <Button variant="quiet" iconOnly aria-label={`Move ${name || `course ${i + 1}`} down`} onPress={() => onChange(moveCourse(names, i, 1))} isDisabled={i === names.length - 1 || disabled}>
                <Icon icon={ArrowDown} size={16} />
              </Button>
              {/* Only the last goes: taking out one in the middle would move every course after it. */}
              {i === names.length - 1 ? (
                <Button variant="quiet" iconOnly aria-label={`Remove ${name || `course ${i + 1}`}`} onPress={() => onChange(removeLastCourse(names))} isDisabled={disabled}>
                  <Icon icon={X} size={16} />
                </Button>
              ) : (
                <span aria-hidden className="w-11 shrink-0" />
              )}
            </li>
          ))}
        </ol>
      ) : null}
      {invalid ? <p className="text-caption text-status-alert">{invalid}</p> : null}
      <InlineError error={error ?? null} />
      <div>
        <Button variant="quiet" onPress={() => onChange(addCourse(names))} isDisabled={disabled || names.length >= MAX_COURSES}>
          <Icon icon={Plus} size={16} /> Add course
        </Button>
      </div>
    </div>
  );
}

/** A quiet default course choice for a menu section; nothing while the merchant has no course names. */
export function SectionCourseSelect({ sectionName, names, value, onChange, disabled }: { sectionName: string; names: string[]; value: string; onChange: (pick: string) => void; disabled: boolean }) {
  const items = courseItems(names);
  if (!items.length) return null;
  return <Select aria-label={`Course for ${sectionName}`} variant="toolbar" size="sm" selectedKey={value} onSelectionChange={(k) => k && onChange(String(k))} items={items} isDisabled={disabled} />;
}
