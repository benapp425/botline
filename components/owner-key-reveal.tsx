"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { EXAMPLE_OWNER_KEY } from "@/ui/mock/owner-key";

export function OwnerKeyReveal() {
  const router = useRouter();
  const [copied, setCopied] = useState(false);
  const [saved, setSaved] = useState(false);
  const ready = copied || saved;

  return (
    <main className="auth-screen" id="content">
      <div className="sheet reveal-sheet" role="dialog" aria-modal="true" aria-labelledby="owner-key-title">
        <h1 id="owner-key-title">Owner Key</h1>
        <p className="mono key-value">{EXAMPLE_OWNER_KEY}</p>
        <button
          type="button"
          className="btn-secondary"
          onClick={() => {
            void navigator.clipboard.writeText(EXAMPLE_OWNER_KEY);
            setCopied(true);
          }}
        >
          {copied ? "Copied" : "Copy"}
        </button>
        <p>Shown once. Store it somewhere safe.</p>
        <label className="save-key">
          <input type="checkbox" checked={saved} onChange={(event) => setSaved(event.target.checked)} />
          I Saved This Key
        </label>
        <button type="button" className="btn-primary" disabled={!ready} onClick={() => router.push("/dashboard")}>
          Done
        </button>
      </div>
    </main>
  );
}
