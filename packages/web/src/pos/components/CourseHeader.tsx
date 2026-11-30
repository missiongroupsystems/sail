"use client";

import { Button, Icon, Menu, MenuItem, MenuTrigger, Pill } from "@sail/ui";
import type { OrderCourse } from "@sail/shared";
import { MoreHorizontal } from "lucide-react";
import { courseActions, courseChip, courseMenu, heldRemainder, type CourseMenuItem } from "../lib/courses";

export type CourseHeaderProps = {
  course: OrderCourse;
  /** Every course of the order, for "Send and hold the rest" (`courseMenu`). */
  courses: readonly OrderCourse[];
  late: boolean;
  closed: boolean;
  offline: boolean;
  onSend: () => void;
  onMenu: (id: CourseMenuItem["id"]) => void;
};

/**
 * A course's header in the order sheet, in `GroupHeader`'s type and height: the name (on two lines when it is long), its
 * state pill ("2 held" beside a sent course with a held remainder), then on the right, unfilled, Send when it has
 * something to send and ⋯ with only what applies to it (no ⋯ when nothing does).
 */
export function CourseHeader({ course, courses, late, closed, offline, onSend, onMenu }: CourseHeaderProps) {
  const chip = courseChip(course, late);
  const held = heldRemainder(course);
  const can = courseActions(course, closed);
  const menu = courseMenu(course, courses, closed);
  return (
    <div className="flex min-h-11 items-center justify-between gap-2 px-2.5 pt-2 pb-1">
      <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
        <span className="line-clamp-2 min-w-0 text-[12px] font-semibold break-words uppercase tracking-[0.04em] text-ink-3">{course.name}</span>
        <span className="flex shrink-0 items-center gap-2">
          <Pill size="sm" tone={chip.tone}>
            {chip.label}
          </Pill>
          {held ? <span className="text-caption whitespace-nowrap text-ink-3">{held}</span> : null}
        </span>
      </span>
      {can.send || menu.length ? (
        <span className="flex shrink-0 items-center gap-2">
          {can.send ? (
            <Button size="md" variant="quiet" aria-label={`Send ${course.name}`} isDisabled={offline} onPress={onSend}>
              Send
            </Button>
          ) : null}
          {menu.length ? (
            <MenuTrigger>
              <Button size="md" variant="quiet" iconOnly aria-label={`More for ${course.name}`} isDisabled={offline} className="text-ink-2">
                <Icon icon={MoreHorizontal} size={18} />
              </Button>
              <Menu minWidth={220} onAction={(k) => onMenu(k as CourseMenuItem["id"])}>
                {menu.map((m) => (
                  <MenuItem key={m.id} id={m.id}>
                    {m.label}
                  </MenuItem>
                ))}
              </Menu>
            </MenuTrigger>
          ) : null}
        </span>
      ) : null}
    </div>
  );
}
