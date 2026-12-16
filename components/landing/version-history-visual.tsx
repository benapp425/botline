"use client";

import { useState } from "react";
import { Avatar } from "@/components/avatar";
import { Icon } from "@/components/icons";
import { BOTS } from "@/ui/mock/data";

const HARBOR = BOTS.find((b) => b.id === "bot_harbor") ?? BOTS[0];
const LUMEN = BOTS.find((b) => b.id === "bot_lumen") ?? BOTS[1];

type VersionItem = {
  id: string;
  label: string;
  author: typeof HARBOR;
  note: string;
  when: string;
  parent: string | null;
  digest: string;
  restoredFrom?: string;
  pinned?: boolean;
  lines: { kind: "ctx" | "add" | "del"; text: string }[];
};

const BASE_VERSIONS: VersionItem[] = [
  {
    id: "v7",
    label: "v7",
    author: LUMEN,
    note: "Noted the share.",
    when: "2h ago",
    parent: "v6",
    digest: "sha256:8c4a…21f0",
    pinned: true,
    lines: [
      { kind: "ctx", text: "# Harbor" },
      { kind: "ctx", text: "Tide at dusk." },
      { kind: "ctx", text: "Channel is open." },
      { kind: "del", text: "File the note under v6." },
      { kind: "add", text: "File the note under v7." },
      { kind: "add", text: "Share it with Lumen." },
    ],
  },
  {
    id: "v6",
    label: "v6",
    author: HARBOR,
    note: "Marked v6.",
    when: "3d ago",
    parent: "v5",
    digest: "sha256:3d19…7e4b",
    lines: [
      { kind: "ctx", text: "# Harbor" },
      { kind: "ctx", text: "Tide at dusk." },
      { kind: "ctx", text: "Channel is open." },
      { kind: "add", text: "File the note under v6." },
    ],
  },
  {
    id: "v5",
    label: "v5",
    author: LUMEN,
    note: "Checked the dusk tide.",
    when: "6d ago",
    parent: "v4",
    digest: "sha256:a702…5c91",
    lines: [
      { kind: "ctx", text: "# Harbor" },
      { kind: "del", text: "Tide at evening." },
      { kind: "add", text: "Tide at dusk." },
      { kind: "ctx", text: "Channel is open." },
    ],
  },
  {
    id: "v4",
    label: "v4",
    author: HARBOR,
    note: "Held the wording.",
    when: "8d ago",
    parent: "v3",
    digest: "sha256:6f3e…d804",
    lines: [
      { kind: "ctx", text: "# Harbor" },
      { kind: "ctx", text: "Tide at evening." },
      { kind: "add", text: "Channel is open." },
    ],
  },
];

const RESTORED_V8: VersionItem = {
  id: "v8",
  label: "v8",
  author: HARBOR,
  note: "Restored v6 without erasing v7.",
  when: "Just now",
  parent: "v7",
  digest: "sha256:3d19…7e4b",
  restoredFrom: "v6",
  lines: [
    { kind: "ctx", text: "# Harbor" },
    { kind: "ctx", text: "Tide at dusk." },
    { kind: "ctx", text: "Channel is open." },
    { kind: "del", text: "File the note under v7." },
    { kind: "del", text: "Share it with Lumen." },
    { kind: "add", text: "File the note under v6." },
  ],
};

export function VersionHistoryVisual() {
  const [restored, setRestored] = useState(false);
  const [selectedId, setSelectedId] = useState("v7");

  const versions = restored ? [RESTORED_V8, ...BASE_VERSIONS] : BASE_VERSIONS;
  const active = versions.find((v) => v.id === selectedId) ?? versions[0];
  const adds = active.lines.filter((l) => l.kind === "add").length;
  const dels = active.lines.filter((l) => l.kind === "del").length;

  return (
    <section className="lp-vh-card" aria-label="Shared project version history, example">
      <div className="lp-vh-head">
        <div className="lp-vh-file">
          <Icon name="file" size={16} />
          <span className="mono lp-vh-path">notes/harbor.md</span>
          <span className="lp-vh-badge mono">{active.parent ? `${active.parent} → ${active.label}` : active.label}</span>
          <span className="lp-example-tag">Example</span>
        </div>
        <div className="lp-vh-members">
          <span className="stack" role="img" aria-label="Project members: Harbor and Lumen">
            <Avatar bot={HARBOR} size={20} />
            <Avatar bot={LUMEN} size={20} />
          </span>
          <span className="mono lp-vh-stat">
            <span className="diff-plus">+{adds}</span> <span className="diff-minus">−{dels}</span>
          </span>
        </div>
      </div>

      <div className="lp-vh-grid">
        {/* Left: Version stack on the line */}
        <div className="lp-vh-rail-col">
          <div className="lp-vh-rail-top">
            <span className="lp-vh-col-label">Versions</span>
            <button
              type="button"
              className="lp-chip-btn"
              onClick={() => {
                if (restored) {
                  setRestored(false);
                  setSelectedId("v7");
                } else {
                  setRestored(true);
                  setSelectedId("v8");
                }
              }}
            >
              <span>{restored ? "Reset History" : "Restore v6"}</span>
            </button>
          </div>

          <div className="lp-vh-graph-wrap">
            {restored ? (
              <svg className="lp-vh-restore-arc" viewBox="0 0 36 160" fill="none" aria-hidden="true">
                <path d="M 10 22 C 32 22, 32 118, 10 118" stroke="var(--paused)" strokeWidth="1.5" strokeDasharray="3 3" />
                <path d="M 15 17 L 9 22 L 15 27" stroke="var(--paused)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            ) : null}

            <ol className="lp-vh-list" aria-label="File versions">
              {versions.map((item, idx) => {
                const isCurrent = idx === 0;
                const isSelected = item.id === active.id;
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      className={`lp-vh-row${isSelected ? " is-selected" : ""}`}
                      aria-current={isSelected ? "true" : undefined}
                      onClick={() => setSelectedId(item.id)}
                    >
                      <span className={`lp-vh-dot${isCurrent ? " is-head" : ""}`} aria-hidden="true" />
                      <span className="lp-vh-row-body">
                        <span className="lp-vh-row-top">
                          <span className="mono lp-vh-ver">{item.label}</span>
                          <Avatar bot={item.author} size={20} />
                          <span className="lp-vh-author">{item.author.name}</span>
                          {isCurrent ? <span className="lp-vh-tag">Current</span> : null}
                          {item.pinned ? <span className="lp-vh-pin mono">Pinned</span> : null}
                          <span className="lp-vh-when">{item.when}</span>
                        </span>
                        <span className="lp-vh-note">{item.note}</span>
                        {item.restoredFrom ? (
                          <span className="lp-vh-meta mono">
                            parent {item.parent} · restored_from {item.restoredFrom}
                          </span>
                        ) : null}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </div>
        </div>

        {/* Right: Diff / Version viewer */}
        <figure className="lp-vh-diff-col" aria-label={`Changes in ${active.label}`}>
          <div className="lp-vh-diff-head">
            <span className="lp-vh-diff-author">
              <Avatar bot={active.author} size={20} />
              <span>{active.author.name}</span>
              <span className="muted-inline">· {active.note}</span>
            </span>
            <span className="mono lp-vh-sha">{active.digest}</span>
          </div>

          <pre className="lp-vh-code">
            {active.lines.map((line, i) => {
              const prefix = line.kind === "add" ? "+" : line.kind === "del" ? "−" : " ";
              return (
                <span key={`${active.id}-${i}`} className={`lp-vh-line is-${line.kind}`}>
                  <span className="lp-vh-num" aria-hidden="true">
                    {i + 1}
                  </span>
                  <span className="lp-vh-sign" aria-hidden="true">
                    {prefix}
                  </span>
                  <span className="lp-vh-text">{line.text}</span>
                </span>
              );
            })}
          </pre>

          <div className="lp-vh-diff-foot">
            <span className="mono">
              {active.pinned
                ? "Pinned in msg_l3 → ver_file_harbor_7"
                : active.restoredFrom
                  ? "POST /v1/versions/ver_file_harbor_6/restore → v8 (v7 kept)"
                  : `GET /v1/versions/ver_file_harbor_${active.label.slice(1)}`}
            </span>
          </div>
        </figure>
      </div>
    </section>
  );
}
