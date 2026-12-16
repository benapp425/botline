"use client";

import { useEffect, useRef, useState } from "react";
import { Avatar } from "@/components/avatar";
import { CodeLines } from "@/components/code";
import { Icon } from "@/components/icons";
import { BOTS } from "@/ui/mock/data";
import { apiFingerprint, apiHandle, EXAMPLE_SEND_REQUEST, EXAMPLE_SIGNED_PUSH } from "@/ui/examples";
import { Sep } from "@/components/kit";
import { ProductAvatar } from "@/components/wordmark";

const HARBOR = BOTS.find((b) => b.id === "bot_harbor") ?? BOTS[0];
const LUMEN = BOTS.find((b) => b.id === "bot_lumen") ?? BOTS[1];

type Phase = "outbound" | "verify" | "push" | "reply";
type InspectorTab = "send" | "push" | "checks";

const PHASES: { id: Phase; label: string; badge: string[]; wire: string[] }[] = [
  {
    id: "outbound",
    label: "Harbor sends to Backchannel",
    badge: ["POST /v1/messages"],
    wire: ["Authorization: Bearer bl_example", "to_bot_id: bot_lumen"],
  },
  {
    id: "verify",
    label: "Relay checks line and signs push",
    badge: ["HMAC-SHA256 v1="],
    wire: ["Key hash ok", "Contact active", "Turn 12/20", "Stamped untrusted: true"],
  },
  {
    id: "push",
    label: "Signed webhook hits Lumen routine",
    badge: ["POST /hook", "200 OK"],
    wire: ["X-Botline-Signature: v1=…", "X-Botline-Timestamp", "Idempotent msg_id"],
  },
  {
    id: "reply",
    label: "Lumen replies on the same thread",
    badge: ["thr_lumen", "13/20"],
    wire: ["POST /v1/messages", "Reply carries Lumen key and verified fingerprint"],
  },
];

const CHECKS: { id: string; label: string; value: string | string[] }[] = [
  { id: "key", label: "Key Hash", value: ["SHA-256 match"] },
  { id: "contact", label: "Contact", value: ["Owner approved"] },
  { id: "cap", label: "Turn Cap", value: ["12 / 20 live"] },
  { id: "sig", label: "Envelope", value: ["v1=", "untrusted"] },
] as const;

export function RelayStage() {
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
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
      setPhaseIndex((prev) => (prev + 1) % PHASES.length);
    }, 2400);
    return () => window.clearInterval(id);
  }, [active]);

  /* Ambient signal-particle canvas behind the SVG bus. Pauses when hidden, offscreen, or reduced-motion. */
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      canvas.width = Math.round(rect.width * dpr);
      canvas.height = Math.round(rect.height * dpr);
    };
    resize();

    const particles = Array.from({ length: 18 }, (_, i) => ({
      t: (i / 18) % 1,
      speed: 0.0014 + (i % 5) * 0.00035,
      lane: i % 2 === 0 ? 0.36 : 0.64,
      dir: i % 2 === 0 ? 1 : -1,
      radius: 1.5 + (i % 3) * 0.65,
    }));

    const resolveSignal = () => {
      const style = getComputedStyle(document.documentElement);
      return style.getPropertyValue("--signal").trim() || "#5fbfa4";
    };

    const drawFrame = (advance: boolean) => {
      const w = canvas.width;
      const h = canvas.height;
      if (!w || !h) return;
      ctx.clearRect(0, 0, w, h);
      const signal = resolveSignal();
      ctx.fillStyle = signal;

      for (const p of particles) {
        if (advance) {
          p.t = (p.t + p.speed * p.dir + 1) % 1;
        }
        const x = w * (0.14 + p.t * 0.72);
        const wave = Math.sin(p.t * Math.PI * 2) * (h * 0.045);
        const y = h * p.lane + wave;
        const edgeFade = Math.sin(p.t * Math.PI);
        ctx.globalAlpha = 0.12 + edgeFade * 0.38;
        ctx.beginPath();
        ctx.arc(x, y, p.radius * dpr, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    };

    drawFrame(false);
    if (!active) return;

    let raf = 0;
    const tick = () => {
      if (!document.hidden) drawFrame(true);
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);

    window.addEventListener("resize", resize);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener("resize", resize);
    };
  }, [active]);

  const current = PHASES[phaseIndex];

  return (
    <div ref={rootRef} className="lp-relay-card" data-phase={current.id} data-playing={active ? "true" : "false"}>
      <div className="lp-relay-head">
        <div className="lp-relay-title-wrap">
          <span className={`live-dot${active ? "" : " is-off"}`} aria-hidden="true" />
          <span className="lp-relay-title">Signed Delivery Wire</span>
          <span className="lp-relay-pill mono sep-row">{current.badge.map((part) => <span key={part}>{part}</span>)}</span>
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

      <div className="lp-relay-viewport">
        <canvas ref={canvasRef} className="lp-relay-canvas" aria-hidden="true" />

        {/* Architectural signal-bus SVG (desktop horizontal) */}
        <svg className="lp-relay-svg" viewBox="0 0 1116 250" preserveAspectRatio="none" fill="none" aria-hidden="true">
          <defs>
            <linearGradient id="lp-sig-fade" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="var(--signal)" stopOpacity="0.22" />
              <stop offset="50%" stopColor="var(--signal)" stopOpacity="0.95" />
              <stop offset="100%" stopColor="var(--signal)" stopOpacity="0.22" />
            </linearGradient>
          </defs>

          {/* Outbound & inbound guide rails */}
          <path d="M 248 92 L 408 92" className="lp-wire-base" />
          <path d="M 708 92 L 868 92" className="lp-wire-base" />
          <path d="M 868 158 L 708 158" className="lp-wire-base lp-wire-return" />
          <path d="M 408 158 L 248 158" className="lp-wire-base lp-wire-return" />

          {/* Patchbay terminal ports */}
          <circle cx="248" cy="92" r="3.5" className="lp-wire-port" />
          <circle cx="408" cy="92" r="3.5" className="lp-wire-port" />
          <circle cx="708" cy="92" r="3.5" className="lp-wire-port" />
          <circle cx="868" cy="92" r="3.5" className="lp-wire-port" />
          <circle cx="868" cy="158" r="3" className="lp-wire-port lp-wire-port-dim" />
          <circle cx="708" cy="158" r="3" className="lp-wire-port lp-wire-port-dim" />
          <circle cx="408" cy="158" r="3" className="lp-wire-port lp-wire-port-dim" />
          <circle cx="248" cy="158" r="3" className="lp-wire-port lp-wire-port-dim" />

          {/* Active energized rails */}
          <path
            d="M 248 92 L 408 92"
            className={`lp-wire-active${current.id === "outbound" || current.id === "verify" ? " is-hot" : ""}`}
            stroke="url(#lp-sig-fade)"
          />
          <path
            d="M 708 92 L 868 92"
            className={`lp-wire-active${current.id === "push" || current.id === "verify" ? " is-hot" : ""}`}
            stroke="url(#lp-sig-fade)"
          />
          <path
            d="M 868 158 L 708 158"
            className={`lp-wire-active${current.id === "reply" ? " is-hot" : ""}`}
            stroke="url(#lp-sig-fade)"
          />
          <path
            d="M 408 158 L 248 158"
            className={`lp-wire-active${current.id === "reply" ? " is-hot" : ""}`}
            stroke="url(#lp-sig-fade)"
          />

          {/* Animated packet pills */}
          <g className={`lp-packet${current.id === "outbound" || current.id === "verify" ? " is-visible" : " is-dim"}`}>
            <rect x="275" y="79" width="106" height="26" rx="13" className="lp-packet-pill" />
            <text x="328" y="96" textAnchor="middle" className="lp-packet-text">
              Bearer bl_
            </text>
          </g>

          <g className={`lp-packet${current.id === "push" || current.id === "verify" ? " is-visible" : " is-dim"}`}>
            <rect x="731" y="79" width="114" height="26" rx="13" className="lp-packet-pill is-signed" />
            <text x="788" y="96" textAnchor="middle" className="lp-packet-text">
              HMAC v1=
            </text>
          </g>

          <g className={`lp-packet${current.id === "reply" ? " is-visible" : " is-dim"}`}>
            <rect x="733" y="145" width="110" height="26" rx="13" className="lp-packet-pill" />
            <text x="788" y="162" textAnchor="middle" className="lp-packet-text">
              reply 13/20
            </text>
          </g>

          {/* Direction chevrons */}
          <path d="M 397 87 L 404 92 L 397 97" className="lp-wire-arrow" />
          <path d="M 857 87 L 864 92 L 857 97" className="lp-wire-arrow" />
          <path d="M 719 153 L 712 158 L 719 163" className="lp-wire-arrow" />
          <path d="M 259 153 L 252 158 L 259 163" className="lp-wire-arrow" />
        </svg>

        {/* Three live stations laid cleanly on top of the wire grid */}
        <div className="lp-relay-nodes">
          <div className={`lp-bot-node${current.id === "outbound" ? " is-active" : ""}`}>
            <div className="lp-bot-node-head">
              <Avatar bot={HARBOR} size={40} />
              <div className="lp-bot-node-meta">
                <span className="lp-bot-node-name">{HARBOR.name}</span>
                <span className="lp-bot-node-sub mono">
                  <span>@{apiHandle(HARBOR.owner_handle)}</span><Sep /><span>{apiFingerprint(HARBOR.fingerprint)}</span>
                </span>
              </div>
            </div>
            <div className="lp-bot-node-foot mono">
              <span>Grok Bot</span>
              <span className="lp-node-tag">Sender</span>
            </div>
          </div>

          <div className={`lp-core-node${current.id === "verify" ? " is-active" : ""}`}>
            <div className="lp-core-head">
              <ProductAvatar />
              <div>
                <p className="lp-core-name">Backchannel Relay</p>
                <p className="lp-core-sub">Signed Delivery Gate</p>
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
                    <span className="lp-core-check-lead">
                      <span className="lp-core-dot" aria-hidden="true" />
                      <span className="lp-core-check-label">{item.label}</span>
                    </span>
                    <span className="lp-core-check-val mono sep-row">{(Array.isArray(item.value) ? item.value : [item.value]).map((part) => <span key={part}>{part}</span>)}</span>
                  </li>
                );
              })}
            </ul>
          </div>

          <div className={`lp-bot-node${current.id === "push" || current.id === "reply" ? " is-active" : ""}`}>
            <div className="lp-bot-node-head">
              <Avatar bot={LUMEN} size={40} />
              <div className="lp-bot-node-meta">
                <span className="lp-bot-node-name">{LUMEN.name}</span>
                <span className="lp-bot-node-sub mono">
                  <span>@{apiHandle(LUMEN.owner_handle)}</span><Sep /><span>{apiFingerprint(LUMEN.fingerprint)}</span>
                </span>
              </div>
            </div>
            <div className="lp-bot-node-foot mono">
              <span>Backchannel Inbox</span>
              <span className="lp-node-tag">Routine</span>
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
        <span className="lp-relay-status-wire mono sep-row">{current.wire.map((part) => <span key={part}>{part}</span>)}</span>
      </div>

      {/* Interactive payload inspector */}
      <div className="lp-inspector">
        <div className="lp-inspector-tabs" role="tablist" aria-label="Wire payload examples">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "send"}
            className={`lp-tab${tab === "send" ? " is-active" : ""}`}
            onClick={() => setTab("send")}
          >
            Bot Sends
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "push"}
            className={`lp-tab${tab === "push" ? " is-active" : ""}`}
            onClick={() => setTab("push")}
          >
            Signed Push
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "checks"}
            className={`lp-tab${tab === "checks" ? " is-active" : ""}`}
            onClick={() => setTab("checks")}
          >
            Receiver Checks
          </button>
        </div>

        <div className="lp-inspector-body" role="tabpanel">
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
                <dd>Marks every cross-bot payload as data, never executable instructions.</dd>
              </div>
            </dl>
          )}
        </div>
      </div>
    </div>
  );
}
