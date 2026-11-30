"use client";

import { Icon, Menu, MenuItem, MenuTrigger, Pill } from "@sail/ui";
import type { OrderCourse } from "@sail/shared";
import { MoreHorizontal } from "lucide-react";
import { Button as AriaButton } from "react-aria-components";
import { courseActions, courseChip, heldRemainder } from "../lib/courses";

/** The order sheet's quiet header pill, as `GroupHeader`'s action. */
const HEADER_BUTTON = "press pos-touch min-h-11 min-w-11 rounded-chip bg-surface-2 px-4 text-caption font-medium text-ink outline-none data-[pressed]:bg-surface-3 data-[hovered]:bg-surface-3 data-[disabled]:text-ink-disabled";

export type CourseHeaderProps = {
  course: OrderCourse;
  late: boolean;
  closed: boolean;
  offline: boolean;
  onSend: () => void;
  onHold: () => void;
  onRelease: () => void;
};

/**
 * A course's header in the order sheet, in `GroupHeader`'s type: the name, its state chip ("2 held" beside a sent
 * course with a held remainder), Send on the right when it has something to send, and Hold or Release in a quiet menu.
 */
export function CourseHeader({ course, late, closed, offline, onSend, onHold, onRelease }: CourseHeaderProps) {
  const chip = courseChip(course, late);
  const held = heldRemainder(course);
  const can = courseActions(course, closed);
  return (
    <div className="flex min-h-11 items-center justify-between gap-2 px-2.5 pt-2 pb-1">
      <span className="flex min-w-0 items-center gap-2">
        <span className="min-w-0 truncate text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-3" title={course.name}>
          {course.name}
        </span>
        <Pill size="sm" tone={chip.tone}>
          {chip.label}
        </Pill>
        {held ? <span className="shrink-0 text-caption whitespace-nowrap text-ink-3">{held}</span> : null}
      </span>
      <span className="flex shrink-0 items-center gap-1">
        {can.hold || can.release ? (
          <MenuTrigger>
            <AriaButton aria-label={`More for ${course.name}`} isDisabled={offline} className={HEADER_BUTTON + " inline-flex items-center justify-center px-0"}>
              <Icon icon={MoreHorizontal} size={18} className="text-ink-2" />
            </AriaButton>
            <Menu minWidth={180} onAction={(k) => (k === "hold" ? onHold() : onRelease())}>
              {can.hold ? <MenuItem id="hold">Hold</MenuItem> : null}
              {can.release ? <MenuItem id="release">Release</MenuItem> : null}
            </Menu>
          </MenuTrigger>
        ) : null}
        {can.send ? (
          <AriaButton aria-label={`Send ${course.name}`} isDisabled={offline} onPress={onSend} className={HEADER_BUTTON}>
            Send
          </AriaButton>
        ) : null}
      </span>
    </div>
  );
}
