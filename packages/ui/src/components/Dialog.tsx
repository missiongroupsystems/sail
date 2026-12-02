"use client";

import { X } from "lucide-react";
import type { ReactNode } from "react";
import { Dialog as AriaDialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { cx } from "../lib/cx";
import { Button } from "./Button";
import { Icon } from "./Icon";

export type DialogProps = {
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
  title: ReactNode;
  children?: ReactNode;
  /** Actions, primary last. Labels state the effect: "Archive outlet", never "OK". */
  footer?: ReactNode;
  isDismissable?: boolean;
  role?: "dialog" | "alertdialog";
  /** The sheet's small × beside the title: for a dialog that only shows something and has no action to close it with. */
  closeButton?: boolean;
  className?: string;
};

/**
 * Back office only (on the POS, modals are reserved for PIN entry).
 * Never used for "Are you sure?" on routine or consequential actions; a labelled
 * button and Undo do that job.
 */
export function Dialog({ isOpen, onOpenChange, title, children, footer, isDismissable = true, role = "dialog", closeButton = false, className }: DialogProps) {
  return (
    <ModalOverlay
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      isDismissable={isDismissable}
      className="fixed inset-0 z-50 flex items-center justify-center bg-(--scrim) p-4 data-[entering]:animate-fade-in data-[exiting]:animate-fade-out"
    >
      <Modal
        className={cx(
          "w-full max-w-[480px] overflow-hidden rounded-tile bg-surface shadow-modal outline-none data-[entering]:animate-rise-in data-[exiting]:animate-rise-out",
          className,
        )}
      >
        <AriaDialog role={role} className="flex flex-col outline-none">
          {({ close }) => (
            <>
              <div className="flex items-start justify-between gap-4 px-5 pt-5">
                <Heading slot="title" className="min-w-0 font-heading text-heading text-ink [overflow-wrap:anywhere]">
                  {title}
                </Heading>
                {closeButton ? (
                  <Button variant="quiet" iconOnly aria-label="Close" onPress={close} className="-mt-1.5 -mr-2 text-ink-2!">
                    <Icon icon={X} size={16} />
                  </Button>
                ) : null}
              </div>
              {children ? <div className="px-5 pt-2 pb-4 text-body text-ink-2">{children}</div> : null}
              {footer ? <footer className="flex flex-wrap items-center justify-end gap-2 px-5 py-4 border-t border-rule-subtle">{footer}</footer> : <div className="pb-5" />}
            </>
          )}
        </AriaDialog>
      </Modal>
    </ModalOverlay>
  );
}
