"use client";

import { useCopy } from "@/components/kit";

export function LandingCopyBlock({ label, value }: { label: string; value: string }) {
  const [copied, copy] = useCopy();
  return (
    <div className="lp-copy-block">
      <div className="lp-copy-head">
        <span className="lp-copy-label">{label}</span>
        <button type="button" className="text-btn" onClick={() => copy(value)}>
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <code className="lp-copy-code mono">{value}</code>
    </div>
  );
}
