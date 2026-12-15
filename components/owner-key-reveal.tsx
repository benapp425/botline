"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "@/components/icons";
import { Checkbox, useCopy } from "@/components/kit";
import { EXAMPLE_OWNER_KEY_GROUPED, ownerKeyForCopy } from "@/ui/mock/owner-key";

/** One-time owner key reveal, shown as a sheet over a dimmed Settings. The key sits on the line. */
export function OwnerKeyReveal() {
  const router = useRouter();
  const [copied, copy] = useCopy();
  const [everCopied, setEverCopied] = useState(false);
  const [saved, setSaved] = useState(false);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const ready = everCopied || saved;

  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  useEffect(() => {
    if (mounted) titleRef.current?.focus({ preventScroll: true });
  }, [mounted]);

  if (!mounted) return null;

  return createPortal(
    <div className="sheet-root reveal-root">
      <div className="sheet-backdrop" aria-hidden="true" />
      <div className="sheet reveal" role="dialog" aria-modal="true" aria-labelledby="owner-key-title" aria-describedby="owner-key-note">
        <h2 id="owner-key-title" ref={titleRef} tabIndex={-1}>
          Owner Key
        </h2>
        <p id="owner-key-note" className="reveal-note">
          Shown once. Store it somewhere safe.
        </p>
        <div className="reveal-line">
          <span className="reveal-rail" aria-hidden="true" />
          <span className="reveal-station" aria-hidden="true" />
          <div className="key-well">
            <code className="key-text" aria-label="Owner key, example">
              {EXAMPLE_OWNER_KEY_GROUPED}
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
          </div>
        </div>
        <p className="reveal-foot">Example key. Use it to sign in to this dashboard. Settings shows only the last 4 characters after this.</p>
        <Checkbox checked={saved} onChange={setSaved}>
          I Saved This Key
        </Checkbox>
        <button type="button" className="btn btn-primary btn-block" disabled={!ready} onClick={() => router.push("/dashboard")}>
          Done
        </button>
      </div>
    </div>,
    document.body,
  );
}
