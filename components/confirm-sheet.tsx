"use client";

import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";

/**
 * Alert at 1280 (centred, [Cancel][Confirm] right-aligned) and a bottom
 * sheet at 390 (radius 14, safe-area padding, stacked 50 px buttons with
 * the action above Cancel).
 */
export function ConfirmSheet({
  open,
  title,
  body,
  confirmLabel,
  tone,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  body: string;
  confirmLabel: string;
  tone: "destructive" | "secondary";
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const titleId = useId();
  const bodyId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  useEffect(() => {
    if (!open || !mounted) return;
    const previous = document.activeElement as HTMLElement | null;
    cancelRef.current?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCancel();
      if (event.key === "Tab" && dialogRef.current) {
        const items = Array.from(dialogRef.current.querySelectorAll<HTMLElement>("button"));
        const first = items[0];
        const last = items[items.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      const fallback = document.getElementById("content");
      if (previous?.isConnected && previous !== document.body) previous.focus({ preventScroll: true });
      else fallback?.focus({ preventScroll: true });
    };
  }, [open, mounted, onCancel]);

  if (!open || !mounted) return null;

  return createPortal(
    <div className="sheet-root">
      <div className="sheet-backdrop" aria-hidden="true" onClick={onCancel} />
      <div ref={dialogRef} role="alertdialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={bodyId} className="sheet alert">
        <h2 id={titleId}>{title}</h2>
        <p id={bodyId}>{body}</p>
        <div className="sheet-actions">
          <button ref={cancelRef} type="button" className="btn btn-secondary sheet-cancel" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className={tone === "destructive" ? "btn btn-destructive" : "btn btn-primary"} onClick={onConfirm}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
