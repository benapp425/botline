"use client";

import { useEffect, useRef } from "react";
import { Icon } from "@/components/icons";
import { PaneHead } from "@/components/kit";

export type SkeletonKind = "rows" | "thread" | "table" | "doc" | "cells" | "profile";

type Head = {
  title: string;
  back?: { label: string; href: string; short?: string; wide?: boolean };
};

function Bar({ w, h = 12 }: { w: number | string; h?: number }) {
  return <span className="skel skel-bar" style={{ width: typeof w === "number" ? `${w}%` : w, height: h }} />;
}

function Dot({ size }: { size: number }) {
  return <span className="skel skel-dot" style={{ width: size, height: size }} />;
}

function Rows() {
  return (
    <div className="skel-rows">
      {[72, 58, 66, 50, 62].map((w, i) => (
        <div key={i} className="skel-row">
          <Dot size={40} />
          <span className="skel-stack">
            <Bar w={w * 0.6} h={13} />
            <Bar w={w * 0.8} h={11} />
            <Bar w={w} h={11} />
          </span>
        </div>
      ))}
    </div>
  );
}

function Thread() {
  return (
    <div className="skel-thread">
      <div className="skel-row skel-title">
        <Dot size={64} />
        <span className="skel-stack">
          <Bar w={34} h={22} />
          <Bar w={52} h={11} />
        </span>
      </div>
      {[82, 64, 74, 48].map((w, i) => (
        <div key={i} className="skel-row skel-msg">
          <Dot size={32} />
          <span className="skel-stack">
            <Bar w={30} h={12} />
            <Bar w={w} h={12} />
            {i % 2 === 0 ? <Bar w={w * 0.6} h={12} /> : null}
          </span>
        </div>
      ))}
    </div>
  );
}

function Table() {
  return (
    <div className="skel-table">
      <Bar w={44} h={12} />
      {[60, 48, 54].map((w, i) => (
        <div key={i} className="skel-tr">
          <Bar w={w} h={12} />
          <Bar w={14} h={12} />
        </div>
      ))}
    </div>
  );
}

function Doc() {
  return (
    <div className="skel-doc">
      <div className="skel-card">
        <Bar w={40} h={12} />
        {[30, 54, 46, 62, 38].map((w, i) => (
          <Bar key={i} w={w} h={12} />
        ))}
      </div>
      <div className="skel-history">
        {[70, 56, 64].map((w, i) => (
          <div key={i} className="skel-stack">
            <Bar w={w} h={12} />
            <Bar w={w * 0.7} h={11} />
          </div>
        ))}
      </div>
    </div>
  );
}

function Cells({ count = 4 }: { count?: number }) {
  return (
    <div className="skel-cells">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="skel-cell">
          <Bar w={28 + ((i * 13) % 20)} h={12} />
          <Bar w={18} h={12} />
        </div>
      ))}
    </div>
  );
}

function Profile() {
  return (
    <div className="skel-thread">
      <div className="skel-row skel-title">
        <Dot size={64} />
        <span className="skel-stack">
          <Bar w={36} h={18} />
          <Bar w={56} h={11} />
          <Bar w={44} h={11} />
        </span>
      </div>
      <Cells count={4} />
    </div>
  );
}

const BODIES: Record<SkeletonKind, () => React.ReactNode> = {
  rows: Rows,
  thread: Thread,
  table: Table,
  doc: Doc,
  cells: () => <Cells />,
  profile: Profile,
};

/** A quiet placeholder in the shape of the pane that is loading. The live region names what is loading. */
export function PaneLoading({ kind, head, what }: { kind: SkeletonKind; head?: Head; what: string }) {
  const Body = BODIES[kind];
  return (
    <div className="state-view" aria-busy="true">
      {head ? <PaneHead center heading={head.title ? 2 : false} back={head.back} title={<span className="pane-title">{head.title}</span>} /> : null}
      <p className="sr" role="status">
        Loading {what}…
      </p>
      <div className="skel-body" aria-hidden="true">
        <Body />
      </div>
    </div>
  );
}

/** Load failed: the pane keeps its header and back, says what failed, and offers Try Again. */
export function PaneError({
  head,
  title,
  body = "Backchannel didn’t answer. Check the connection, then try again.",
  onRetry,
  focus = false,
}: {
  head?: Head;
  title: string;
  body?: string;
  onRetry: () => void;
  /** Move focus to Try Again (after a retry fails again, or when the pane was pushed). */
  focus?: boolean;
}) {
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (focus) button.current?.focus({ preventScroll: true });
  }, [focus]);
  return (
    <div className="state-view">
      {head ? <PaneHead center heading={head.title ? 2 : false} back={head.back} title={<span className="pane-title">{head.title}</span>} /> : null}
      <div className="empty" role="alert">
        <div className="empty-inner">
          <span className="empty-icon empty-icon-error" aria-hidden="true">
            <Icon name="info" size={24} />
          </span>
          <h2>{title}</h2>
          <p>{body}</p>
          <div className="empty-action">
            <button ref={button} type="button" className="btn btn-secondary" onClick={onRetry}>
              Try Again
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
