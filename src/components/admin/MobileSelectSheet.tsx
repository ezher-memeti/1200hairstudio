"use client";

import { useLayoutEffect, useRef, type MutableRefObject, type ReactNode, type RefObject } from "react";
import { lockSelectionScroll } from "@/lib/ui/selection-scroll-lock";
import styles from "./AdminSelect.module.css";

type Props = {
  id: string;
  titleId: string;
  className: string;
  children: ReactNode;
  trigger: RefObject<HTMLButtonElement | null>;
  search: RefObject<HTMLInputElement | null>;
  panel: MutableRefObject<HTMLElement | null>;
  session: MutableRefObject<((restore: boolean) => void) | null>;
  onDismiss: (restore?: boolean) => void;
};

export default function MobileSelectSheet({
  id, titleId, className, children, trigger, search, panel, session, onDismiss,
}: Props) {
  const dialog = useRef<HTMLDialogElement | null>(null);

  useLayoutEffect(() => {
    const node = dialog.current;
    const button = trigger.current;
    if (!node || !button) return;

    const release = lockSelectionScroll(button);
    const viewport = window.visualViewport;
    let frame = 0;
    let closed = false;

    const measure = () => {
      frame = 0;
      // Keyboard movement only resizes the dialog. It never moves or refocuses the trigger.
      node.style.setProperty("--select-viewport-top", `${viewport?.offsetTop ?? 0}px`);
      node.style.setProperty("--select-viewport-left", `${viewport?.offsetLeft ?? 0}px`);
      node.style.setProperty("--select-viewport-height", `${viewport?.height ?? window.innerHeight}px`);
      node.style.setProperty("--select-viewport-width", `${viewport?.width ?? window.innerWidth}px`);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    const finish = (restore: boolean) => {
      if (closed) return;
      closed = true;
      if (document.activeElement instanceof HTMLElement && node.contains(document.activeElement)) {
        document.activeElement.blur();
      }
      if (node.open) node.close();
      if (restore && button.isConnected) button.focus({ preventScroll: true });
      release();
    };

    session.current = finish;
    node.style.fontFamily = getComputedStyle(button).fontFamily;
    measure();
    node.showModal();
    search.current?.focus({ preventScroll: true });
    window.addEventListener("resize", schedule);
    viewport?.addEventListener("resize", schedule);
    viewport?.addEventListener("scroll", schedule);

    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", schedule);
      viewport?.removeEventListener("resize", schedule);
      viewport?.removeEventListener("scroll", schedule);
      finish(false);
      if (session.current === finish) session.current = null;
    };
  }, [trigger, search, session]);

  return (
    <dialog
      id={id}
      ref={node => { dialog.current = node; panel.current = node; }}
      aria-labelledby={titleId}
      className={`${styles.sheet} ${className}`}
      onCancel={event => {
        event.preventDefault();
        event.stopPropagation();
        onDismiss(true);
      }}
      onKeyDown={event => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onDismiss(true);
        }
      }}
    >
      {children}
    </dialog>
  );
}
