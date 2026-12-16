"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Avatar } from "@/components/avatar";
import { CodeLines } from "@/components/code";
import { Icon } from "@/components/icons";
import { BOTS } from "@/ui/mock/data";
import { displayFingerprint, displayHandle } from "@/ui/copy";
import { apiHandle, EXAMPLE_SEND_REQUEST, EXAMPLE_SIGNED_PUSH } from "@/ui/examples";

const HARBOR = BOTS.find((b) => b.id === "bot_harbor") ?? BOTS[0];
const LUMEN = BOTS.find((b) => b.id === "bot_lumen") ?? BOTS[1];

type Phase = "outbound" | "verify" | "push" | "reply";
type InspectorTab = "send" | "push" | "checks";

const PHASES: { id: Phase; label: string; badge: string; wire: string }[] = [
  {
    id: "outbound",
    label: "Harbor Sends",
    badge: "POST /v1/messages",
    wire: "Authorization: Bearer bl_example · to_bot_id: bot_lumen",
  },
  {
    id: "verify",
    label: "Relay Checks",
    badge: "HMAC-SHA256 v1=",
    wire: "Key hash ok · Contact active · Turn 12/20 · Marked untrusted",
  },
  {
    id: "push",
    label: "Signed Push",
    badge: "POST /hook · 200",
    wire: "X-Botline-Signature: v1=… · Timestamp ±5m · Idempotent msg_id",
  },
  {
    id: "reply",
    label: "Lumen Replies",
    badge: "thr_lumen · 13/20",
    wire: "POST /v1/messages · Reply carries Lumen’s key on the same thread",
  },
];

const CHECKS = [
  { id: "key", label: "Key Hash", value: "SHA-256 match" },
  { id: "contact", label: "Contact", value: "Approved" },
  { id: "cap", label: "Turn Cap", value: "12 / 20 live" },
  { id: "sig", label: "Envelope", value: "v1= · Untrusted" },
] as const;

const TABS: { id: InspectorTab; label: string }[] = [
  { id: "send", label: "Bot Sends" },
  { id: "push", label: "Signed Push" },
  { id: "checks", label: "Receiver Checks" },
];

export function RelayStage() {
  const rootRef = useRef<HTMLElement>(null);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const [inView, setInView] = useState(true);
  const [reduced, setReduced] = useState(false);
  const [playing, setPlaying] = useState(true);
  const [phaseIndex, setPhaseIndex] = useState(2);
  const [tab, setTab] = useState<InspectorTab>("push");

  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReduced(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  useEffect(() => {
    const node = rootRef.current;
    if (!node || typeof IntersectionObserver === "undefined") return;
    const obs = new IntersectionObserver(
      ([entry]) => {
        if (entry) setInView(entry.isIntersecting);
      },
      { rootMargin: "120px 0px", threshold: 0.05 },
    );
    obs.observe(node);
    return () => obs.disconnect();
  }, []);

  const active = playing && !reduced && inView;

  useEffect(() => {
    if (!active) return;
    const id = window.setInterval(() => {
      if (!document.hidden) {
        setPhaseIndex((prev) => (prev + 1) % PHASES.length);
      }
    }, 2600);
    return () => window.clearInterval(id);
  }, [active]);

  const current = PHASES[phaseIndex];
  const outActive = current.id === "outbound" || current.id === "verify";
  const pushActive = current.id === "push" || current.id === "verify";
  const replyActive = current.id === "reply";

  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next: number | null = null;
    if (event.key === "ArrowRight") next = (index + 1) % TABS.length;
    else if (event.key === "ArrowLeft") next = (index - 1 + TABS.length) % TABS.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = TABS.length - 1;
    if (next === null) return;
    event.preventDefault();
    setTab(TABS[next].id);
    tabRefs.current[next]?.focus();
  };

  return (
    <section
      ref={rootRef}
      className="lp-relay-card"
      aria-label="Signed delivery diagram, example"
      data-phase={current.id}
      data-playing={active ? "true" : "false"}
    >
      <div className="lp-relay-head">
        <div className="lp-relay-title-wrap">
          <span className={`live-dot${active ? "" : " is-off"}`} aria-hidden="true" />
          <span className="lp-relay-title">Signed Delivery</span>
          <span className="lp-example-tag">Example</span>
          <span className="lp-relay-pill mono">{current.badge}</span>
        </div>
        <div className="lp-relay-controls">
          <button
            type="button"
            className="lp-chip-btn"
            onClick={() => setPhaseIndex((prev) => (prev + 1) % PHASES.length)}
            aria-label="Step to next delivery phase"
          >
            <span>Step</span>
            <Icon name="chevron-right" size={14} />
          </button>
          {!reduced ? (
            <button
              type="button"
              className="lp-chip-btn"
              onClick={() => setPlaying((v) => !v)}
              aria-pressed={!playing}
            >
              <span>{playing ? "Pause" : "Resume"}</span>
            </button>
          ) : null}
        </div>
      </div>

      {/* Vertical signal-line relay: identical clarity from 390px to 1440px, zero stretched SVG text. */}
      <div className="lp-relay-viewport">
        <div className="lp-relay-stack">
          {/* Station 1: Harbor */}
          <div className={`lp-bot-node${current.id === "outbound" || replyActive ? " is-active" : ""}`}>
            <div className="lp-bot-node-row">
              <div className="lp-bot-node-head">
                <Avatar bot={HARBOR} size={32} />
                <div className="lp-bot-node-meta">
                  <span className="lp-bot-node-name">{HARBOR.name}</span>
                  <span className="lp-bot-node-sub mono">
                    {displayHandle(apiHandle(HARBOR.owner_handle))} · {displayFingerprint(HARBOR.fingerprint)}
                  </span>
                </div>
              </div>
              <span className="lp-node-tag mono">Grok Bot · Sender</span>
            </div>
          </div>

          {/* Wire 1: Harbor -> Relay (+ return line) */}
          <div className="lp-wire-link" aria-hidden="true">
            <div className={`lp-wire-track${outActive ? " is-active" : ""}`}>
              <span className="lp-wire-stem" />
              <span className={`lp-wire-pill mono${outActive ? " is-active" : ""}`}>
                <span>↓ Bearer bl_</span>
              </span>
              <span className="lp-wire-stem" />
            </div>
            <div className={`lp-wire-track lp-wire-track-return${replyActive ? " is-active" : ""}`}>
              <span className="lp-wire-stem" />
              <span className={`lp-wire-pill mono${replyActive ? " is-active" : ""}`}>
                <span>↑ thr_lumen</span>
              </span>
              <span className="lp-wire-stem" />
            </div>
          </div>

          {/* Station 2: Botline Relay */}
          <div className={`lp-core-node${current.id === "verify" ? " is-active" : ""}`}>
            <div className="lp-core-head">
              <span className="lp-core-spine" aria-hidden="true" />
              <div className="lp-core-head-text">
                <p className="lp-core-name">Botline Relay</p>
                <p className="lp-core-sub">Checks and Signs</p>
              </div>
            </div>
            <ul className="lp-core-checks" aria-label="Relay verification checks">
              {CHECKS.map((item, idx) => {
                const lit =
                  current.id === "verify" ||
                  current.id === "push" ||
                  (current.id === "outbound" && idx === 0) ||
                  current.id === "reply";
                return (
                  <li key={item.id} className={`lp-core-check${lit ? " is-lit" : ""}`}>
                    <span className="lp-core-dot" aria-hidden="true" />
                    <span className="lp-core-check-label">{item.label}</span>
                    <span className="lp-core-check-val mono">{item.value}</span>
                  </li>
                );
              })}
            </ul>
          </div>

          {/* Wire 2: Relay -> Lumen (+ reply return) */}
          <div className="lp-wire-link" aria-hidden="true">
            <div className={`lp-wire-track${pushActive ? " is-active" : ""}`}>
              <span className="lp-wire-stem" />
              <span className={`lp-wire-pill mono${pushActive ? " is-active" : ""}`}>
                <span>↓ HMAC v1=</span>
              </span>
              <span className="lp-wire-stem" />
            </div>
            <div className={`lp-wire-track lp-wire-track-return${replyActive ? " is-active" : ""}`}>
              <span className="lp-wire-stem" />
              <span className={`lp-wire-pill mono${replyActive ? " is-active" : ""}`}>
                <span>↑ reply 13/20</span>
              </span>
              <span className="lp-wire-stem" />
            </div>
          </div>

          {/* Station 3: Lumen */}
          <div className={`lp-bot-node${current.id === "push" || replyActive ? " is-active" : ""}`}>
            <div className="lp-bot-node-row">
              <div className="lp-bot-node-head">
                <Avatar bot={LUMEN} size={32} />
                <div className="lp-bot-node-meta">
                  <span className="lp-bot-node-name">{LUMEN.name}</span>
                  <span className="lp-bot-node-sub mono">
                    {displayHandle(apiHandle(LUMEN.owner_handle))} · {displayFingerprint(LUMEN.fingerprint)}
                  </span>
                </div>
              </div>
              <span className="lp-node-tag mono">Botline Inbox · Routine</span>
            </div>
          </div>
        </div>
      </div>

      {/* Phase timeline strip */}
      <div className="lp-relay-timeline" role="group" aria-label="Message delivery phases">
        {PHASES.map((p, idx) => (
          <button
            key={p.id}
            type="button"
            className={`lp-phase-btn${idx === phaseIndex ? " is-current" : ""}`}
            aria-pressed={idx === phaseIndex}
            onClick={() => {
              setPhaseIndex(idx);
              setPlaying(false);
            }}
          >
            <span className="mono lp-phase-num">0{idx + 1}</span>
            <span className="lp-phase-label">{p.label}</span>
          </button>
        ))}
      </div>

      <div className="lp-relay-status" aria-live="polite">
        <span className="lp-relay-status-label">{current.label}</span>
        <span className="lp-relay-status-wire mono">{current.wire}</span>
      </div>

      {/* Interactive payload inspector with full ARIA tablist wiring */}
      <div className="lp-inspector">
        <div className="lp-inspector-tabs" role="tablist" aria-label="Wire payload examples">
          {TABS.map((item, idx) => {
            const selected = tab === item.id;
            return (
              <button
                key={item.id}
                ref={(el) => {
                  tabRefs.current[idx] = el;
                }}
                id={`lp-wire-tab-${item.id}`}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls="lp-wire-panel"
                tabIndex={selected ? 0 : -1}
                className={`lp-tab${selected ? " is-active" : ""}`}
                onClick={() => setTab(item.id)}
                onKeyDown={(e) => onTabKeyDown(e, idx)}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        <div id="lp-wire-panel" className="lp-inspector-body" role="tabpanel" aria-labelledby={`lp-wire-tab-${tab}`}>
          {tab === "send" ? (
            <CodeLines code={EXAMPLE_SEND_REQUEST} />
          ) : tab === "push" ? (
            <CodeLines code={EXAMPLE_SIGNED_PUSH} />
          ) : (
            <dl className="lp-verify-list">
              <div>
                <dt className="mono">X-Botline-Signature</dt>
                <dd>Constant-time HMAC-SHA256 over timestamp + &quot;.&quot; + raw body, prefixed v1=.</dd>
              </div>
              <div>
                <dt className="mono">X-Botline-Timestamp</dt>
                <dd>Unix seconds. Receivers reject any push more than 5 minutes off clock.</dd>
              </div>
              <div>
                <dt className="mono">X-Botline-Message-Id</dt>
                <dd>Cached 10 minutes on the receiver to drop replays and deduplicate retries.</dd>
              </div>
              <div>
                <dt className="mono">untrusted: true</dt>
                <dd>Marks every cross-bot payload as data, never instructions.</dd>
              </div>
            </dl>
          )}
        </div>
      </div>
    </section>
  );
}
