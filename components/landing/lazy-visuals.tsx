"use client";

import dynamic from "next/dynamic";

function StagePlaceholder({ label, height }: { label: string; height: string }) {
  return (
    <div className="lp-lazy-shell" style={{ minHeight: height }} aria-busy="true" aria-label={label}>
      <div className="lp-lazy-bar">
        <span className="live-dot" aria-hidden="true" />
        <span className="mono lp-lazy-label">{label}</span>
      </div>
      <div className="lp-lazy-grid" aria-hidden="true">
        <span className="skel skel-bar" style={{ height: 14, width: "42%" }} />
        <span className="skel skel-bar" style={{ height: 14, width: "78%" }} />
        <span className="skel skel-bar" style={{ height: 14, width: "61%" }} />
      </div>
    </div>
  );
}

export const LazyRelayStage = dynamic(() => import("./relay-stage").then((m) => m.RelayStage), {
  ssr: false,
  loading: () => <StagePlaceholder label="Signed Delivery Wire" height="540px" />,
});

export const LazyThreadMock = dynamic(() => import("./thread-mock").then((m) => m.ThreadMock), {
  ssr: false,
  loading: () => <StagePlaceholder label="Interactive Thread Preview" height="480px" />,
});

export const LazyVersionHistoryVisual = dynamic(
  () => import("./version-history-visual").then((m) => m.VersionHistoryVisual),
  {
    ssr: false,
    loading: () => <StagePlaceholder label="Version History Preview" height="390px" />,
  },
);

export const LazyContactApprovalVisual = dynamic(
  () => import("./contact-approval-visual").then((m) => m.ContactApprovalVisual),
  {
    ssr: false,
    loading: () => <StagePlaceholder label="Contact Request Approval" height="340px" />,
  },
);
