"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "@/components/icons";
import { Checkbox, useCopy } from "@/components/kit";
import type { LoadStatus } from "@/ui/mock/load";
import { EXAMPLE_OWNER_KEY_GROUPED, ownerKeyForCopy } from "@/ui/mock/owner-key";

const FOCUSABLE = "button:not(:disabled), input:not(:disabled), a[href], [tabindex]:not([tabindex='-1'])";

/**
 * One-time owner key reveal, shown as a sheet over a dimmed Settings. The key sits on the line.
 * Focus stays inside the sheet. Escape closes it only once the key is copied or marked saved.
 */
export function OwnerKeyReveal({ status = "ready", onRetry }: { status?: LoadStatus; onRetry?: () => void }) {
  const router = useRouter();
  const [copied, copy] = useCopy();
  const [everCopied, setEverCopied] = useState(false);
  const [saved, setSaved] = useState(false);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const ready = everCopied || saved;
  const groups = EXAMPLE_OWNER_KEY_GROUPED.split(" ");

  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  useEffect(() => {
    if (mounted) titleRef.current?.focus({ preventScroll: true });
  }, [mounted, status]);

  useEffect(() => {
    if (!mounted) return;
    const onKey = (event: KeyboardEvent) => {
      const sheet = sheetRef.current;
      if (!sheet) return;
      if (event.key === "Escape" && ready) {
        event.preventDefault();
        router.push("/dashboard");
      }
      if (event.key === "Tab") {
        const items = Array.from(sheet.querySelectorAll<HTMLElement>(FOCUSABLE));
        const first = items[0];
        const last = items[items.length - 1];
        if (!first || !last) return;
        const inside = sheet.contains(document.activeElement);
        if (event.shiftKey && (document.activeElement === first || !inside)) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && (document.activeElement === last || !inside)) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mounted, ready, router]);

  if (!mounted) return null;

  let well: React.ReactNode;
  if (status === "loading") {
    well = (
      <div className="key-well" aria-busy="true">
        <span className="sr" role="status">
          Loading the owner key…
        </span>
        <span className="skel skel-bar key-skel" aria-hidden="true" />
      </div>
    );
  } else if (status === "error") {
    well = (
      <div className="key-well key-well-error" role="alert">
        <span className="key-error">The key didn’t load. It’s still valid. Try again to show it.</span>
        <button type="button" className="key-copy" onClick={onRetry}>
          Try Again
        </button>
      </div>
    );
  } else {
    well = (
      <div className="key-well">
        <code className="key-text" aria-label={`Owner key, example: ${ownerKeyForCopy()}`}>
          {groups.map((group, index) => (
            <span key={index} className="key-group">
              {group}
            </span>
          ))}
        </code>
        <button
          type="button"
          className="key-copy"
          onClick={() => {
            copy(ownerKeyForCopy());
            setEverCopied(true);
          }}
        >
          <Icon name={copied ? "check" : "copy"} size={14} />
          <span>{copied ? "Copied" : "Copy"}</span>
        </button>
        <span className="sr" role="status" aria-live="polite">
          {copied ? "Owner key copied." : ""}
        </span>
      </div>
    );
  }

  return createPortal(
    <div className="sheet-root reveal-root">
      <div className="sheet-backdrop" aria-hidden="true" />
      <div
        ref={sheetRef}
        className="sheet reveal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="owner-key-title"
        aria-describedby="owner-key-note"
      >
        <h2 id="owner-key-title" ref={titleRef} tabIndex={-1}>
          Owner Key
        </h2>
        <p id="owner-key-note" className="reveal-note">
          Shown once. Store it somewhere safe.
        </p>
        <div className="reveal-line">
          <span className="reveal-rail" aria-hidden="true" />
          <span className="reveal-station" aria-hidden="true" />
          {well}
        </div>
        <p className="reveal-foot">Example key. Use it to sign in to this dashboard. Settings shows only the last 4 characters after this.</p>
        <Checkbox checked={saved} onChange={setSaved} disabled={status !== "ready"}>
          I Saved This Key
        </Checkbox>
        <button type="button" className="btn btn-primary btn-block" disabled={!ready || status !== "ready"} onClick={() => router.push("/dashboard")}>
          Done
        </button>
      </div>
    </div>,
    document.body,
  );
}
