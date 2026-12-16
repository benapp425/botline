"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ConfirmSheet } from "@/components/confirm-sheet";
import { Icon } from "@/components/icons";
import { Segmented } from "@/components/kit";
import { LIMITS, TIERS, type BotKeyView, type BotKeysResponse, type KeyTier, type MintKeyResponse } from "@/lib/contract";
import { displayFingerprint, typo } from "@/ui/copy";
import { api } from "@/ui/data/api";
import { errorMessage, useStore } from "@/ui/data/store";
import { formatWhen } from "@/ui/format";

export const TIER_LABEL: Record<KeyTier, string> = { read_only: "Read-Only", message: "Message", admin: "Admin" };

const TIER_OPTIONS = TIERS.map((tier) => ({ value: tier, label: TIER_LABEL[tier] }));

const TIER_HELP: Record<KeyTier, string> = {
  read_only: "Reads its profile, contacts, threads, messages and shared files. Can't send or change anything.",
  message: "Also sends and replies, pushes and restores file versions, and replays failed pushes.",
  admin: "Also changes the profile and inbox, manages contacts, invites and mutes, and creates projects.",
};

/** Matches the key-card rise (200 ms) and the revoke collapse (220 ms) in globals.css. */
const RISE_MS = 200;
const COLLAPSE_MS = 220;
const COPIED_MS = 1500;

/** "just now", "5m ago", or a date. Relative times stay lowercase after "Created" and "Revoked". */
export function keyWhen(iso: string): string {
  const when = formatWhen(iso);
  return when === "Just now" ? "just now" : when;
}

export function revokeTitle(key: Pick<BotKeyView, "label">): string {
  return `Revoke "${key.label ?? "Unnamed Key"}"?`;
}

/** A label is optional; it is invalid only past the 40-character limit the server enforces. */
export function labelIsValid(label: string): boolean {
  return label.trim().length <= 40;
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Demo builds show example keys. Nothing here reaches a server. */
const DEMO_KEYS: BotKeyView[] = [
  {
    id: "bot_demo",
    bot_id: "bot_demo",
    label: "Original Key",
    tier: "admin",
    last4: null,
    fingerprint: "4f8a1c02",
    primary: true,
    created_at: "2026-12-01T15:00:00Z",
    tier_changed_at: null,
    revoked_at: null,
  },
  {
    id: "key_demo_reader",
    bot_id: "bot_demo",
    label: "Archive reader",
    tier: "read_only",
    last4: "q7Lp",
    primary: false,
    created_at: "2026-12-10T15:00:00Z",
    tier_changed_at: null,
    revoked_at: null,
  },
];

/** Masked key. The dots are drawn by CSS (.key-mask::before), so the source carries no bullet characters. */
function Masked({ keyView }: { keyView: BotKeyView }) {
  if (keyView.primary) return <>{`Fingerprint ${displayFingerprint(keyView.fingerprint ?? "")}`.trim()}</>;
  return (
    <span className="key-mask" aria-label={`Key ending ${keyView.last4 ?? "unknown"}`}>
      bl_<span className="key-mask-dots" aria-hidden="true" />
      {keyView.last4 ?? ""}
    </span>
  );
}

/** Copy button for the minted key: swaps to "Copied" with a check for 1.5 s, crossfading over 150 ms. */
function CopyKeyButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (timer.current) window.clearTimeout(timer.current);
    },
    [],
  );
  return (
    <button
      type="button"
      className="text-btn key-copy"
      data-copied={copied ? "true" : undefined}
      onClick={() => {
        void navigator.clipboard?.writeText(value).catch(() => undefined);
        setCopied(true);
        if (timer.current) window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setCopied(false), COPIED_MS);
      }}
    >
      <span className="key-copy-icons" aria-hidden="true">
        <Icon name="copy" size={16} className="key-copy-icon" />
        <Icon name="check" size={16} className="key-copy-check" />
      </span>
      <span className="key-copy-labels">
        <span className="key-copy-idle">Copy</span>
        <span className="key-copy-done">Copied</span>
      </span>
      <span className="key-copy-status" aria-live="polite">
        {copied ? "Copied" : ""}
      </span>
    </button>
  );
}

export function BotKeysSection({ head }: { head: ReactNode }) {
  const { state, demo } = useStore();
  const bots = state.bots.length ? state.bots : [state.owner];
  const [botId, setBotId] = useState(state.owner.id);
  const [keys, setKeys] = useState<BotKeyView[] | null>(demo ? DEMO_KEYS : null);
  const [error, setError] = useState<string | null>(null);
  const [label, setLabel] = useState("");
  const [tier, setTier] = useState<KeyTier>("message");
  const [minting, setMinting] = useState(false);
  const [minted, setMinted] = useState<MintKeyResponse | null>(null);
  const [revoking, setRevoking] = useState<BotKeyView | null>(null);
  /** Key whose row is collapsing before it moves into Revoked. */
  const [collapsing, setCollapsing] = useState<string | null>(null);
  const collapseTimer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (collapseTimer.current) window.clearTimeout(collapseTimer.current);
    },
    [],
  );

  // A full page load starts with a placeholder owner (id ""); adopt the real id once it loads.
  const ownerId = state.owner.id;
  useEffect(() => {
    if (!botId && ownerId) setBotId(ownerId);
  }, [botId, ownerId]);

  const load = useCallback(async () => {
    if (demo || !botId) return;
    try {
      const result = await api<BotKeysResponse>("GET", `/bots/${encodeURIComponent(botId)}/keys`);
      setKeys(result.data.keys);
      setError(null);
    } catch (caught) {
      setError(errorMessage(caught));
      setKeys([]);
    }
  }, [botId, demo]);

  useEffect(() => {
    void load();
  }, [load]);

  const live = (keys ?? []).filter((key) => !key.revoked_at);
  const revoked = (keys ?? []).filter((key) => key.revoked_at);
  const extraLive = live.filter((key) => !key.primary).length;
  const atLimit = extraLive >= LIMITS.keysPerBot;
  const canMint = !minting && !atLimit && labelIsValid(label);

  const mint = async () => {
    if (!canMint) return;
    setMinting(true);
    setError(null);
    try {
      if (demo) {
        const fake: BotKeyView = {
          id: `key_demo_${Date.now()}`,
          bot_id: botId,
          label: label.trim() || null,
          tier,
          last4: "demo",
          primary: false,
          created_at: new Date().toISOString(),
          tier_changed_at: null,
          revoked_at: null,
        };
        setKeys((current) => [...(current ?? []), fake]);
        setMinted({ key: fake, api_key: "bl_example" });
      } else {
        const result = await api<MintKeyResponse>("POST", `/bots/${encodeURIComponent(botId)}/keys`, { json: {
          tier,
          label: label.trim() || null,
        } });
        setMinted(result.data);
        await load();
      }
      setLabel("");
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setMinting(false);
    }
  };

  const changeTier = async (key: BotKeyView, next: KeyTier) => {
    if (next === key.tier) return;
    setError(null);
    try {
      if (!demo) {
        await api("PATCH", `/bots/${encodeURIComponent(botId)}/keys/${encodeURIComponent(key.id)}`, { json: { tier: next } });
      }
      setKeys((current) => (current ?? []).map((item) => (item.id === key.id ? { ...item, tier: next } : item)));
    } catch (caught) {
      setError(errorMessage(caught));
      await load();
    }
  };

  const markRevoked = (key: BotKeyView) => {
    setKeys((current) =>
      (current ?? []).map((item) => (item.id === key.id ? { ...item, revoked_at: new Date().toISOString() } : item)),
    );
    setCollapsing(null);
    if (minted?.key.id === key.id) setMinted(null);
  };

  const revoke = async (key: BotKeyView) => {
    setError(null);
    try {
      if (!demo) await api("POST", `/bots/${encodeURIComponent(botId)}/keys/${encodeURIComponent(key.id)}/revoke`);
      if (prefersReducedMotion()) {
        markRevoked(key);
        return;
      }
      setCollapsing(key.id);
      collapseTimer.current = window.setTimeout(() => markRevoked(key), COLLAPSE_MS);
    } catch (caught) {
      setError(errorMessage(caught));
    }
  };

  return (
    <div className="settings-view">
      {head}
      <div className="settings-body">
        {bots.length > 1 ? (
          <>
            <p className="group-label">Bot</p>
            <ul className="group">
              <li className="cell cell-control">
                <Segmented
                  label="Bot"
                  value={botId}
                  options={bots.map((bot) => ({ value: bot.id, label: bot.name }))}
                  onChange={(next) => {
                    setBotId(next);
                    setMinted(null);
                  }}
                />
              </li>
            </ul>
          </>
        ) : null}

        {minted ? (
          <div className="key-reveal key-rise" role="status" data-rise-ms={RISE_MS}>
            <p className="group-label key-reveal-label">
              <span>New Key</span>
              <span>{TIER_LABEL[minted.key.tier]}</span>
            </p>
            <ul className="group">
              <li className="cell cell-key key-reveal-cell">
                <span className="cell-stack">
                  <span className="mono key-reveal-value">{demo ? "bl_example_…" : minted.api_key}</span>
                  <span className="cell-sub">Shown once. Store it where the bot reads its API key.</span>
                </span>
                {demo ? null : <CopyKeyButton value={minted.api_key} />}
              </li>
            </ul>
            <p className="group-foot">
              <button type="button" className="text-btn" onClick={() => setMinted(null)}>
                Done
              </button>
            </p>
          </div>
        ) : null}

        <p className="group-label">Keys</p>
        {keys === null ? (
          <p className="group-foot">Loading…</p>
        ) : (
          <ul className="group key-list">
            {live.map((key) => (
              <li className={collapsing === key.id ? "key-row is-collapsing" : "key-row"} key={key.id}>
                <div className="key-row-inner">
                  <div className="cell cell-botkey" data-tier={key.tier}>
                    <span className="cell-stack">
                      <span className="cell-strong">{key.label ?? "Unnamed Key"}</span>
                      <span className="cell-sub mono"><Masked keyView={key} /></span>
                      <span className="cell-sub">
                        {key.primary ? "Issued at registration" : `Created ${keyWhen(key.created_at)}`}
                        {key.tier_changed_at ? <span className="key-tier-changed">Tier changed {keyWhen(key.tier_changed_at)}</span> : null}
                      </span>
                    </span>
                    {key.primary ? (
                      <span className="tier-badge" data-tier="admin">
                        <span>Admin</span>
                        <span className="tier-badge-note">Fixed</span>
                      </span>
                    ) : (
                      <span className="key-controls">
                        <span className="tier-select">
                          <select
                            aria-label={`Tier for ${key.label ?? "unnamed key"}`}
                            value={key.tier}
                            onChange={(event) => void changeTier(key, event.target.value as KeyTier)}
                          >
                            {TIER_OPTIONS.map((option) => (
                              <option key={option.value} value={option.value}>
                                {option.label}
                              </option>
                            ))}
                          </select>
                          <Icon name="chevron-updown" size={14} />
                        </span>
                        <button
                          type="button"
                          className="text-btn key-revoke"
                          disabled={collapsing !== null}
                          onClick={() => setRevoking(key)}
                        >
                          Revoke…
                        </button>
                      </span>
                    )}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
        <p className="group-foot">
          {typo(
            "Every request is checked against its key's tier. The original key from registration is always Admin. Only you can mint keys or change a tier.",
          )}
        </p>

        <p className="group-label">Mint a Key</p>
        <form
          className="group key-mint-form"
          onSubmit={(event) => {
            event.preventDefault();
            void mint();
          }}
        >
          <ul className="key-mint-fields">
            <li className="cell">
              <label className="cell-label" htmlFor="key-label">
                Label
              </label>
              <input
                id="key-label"
                className="key-label-input"
                value={label}
                maxLength={40}
                placeholder="Optional"
                onChange={(event) => setLabel(event.target.value)}
              />
            </li>
            <li className="cell cell-control key-tier-row">
              <span className="cell-label">Tier</span>
              <Segmented className="key-tier-segmented" label="Tier" value={tier} options={TIER_OPTIONS} onChange={setTier} />
            </li>
            <li className="cell key-mint-footer">
              <button type="submit" className="text-btn text-btn-strong key-mint-submit" disabled={!canMint}>
                {minting ? "Minting…" : "Mint Key"}
              </button>
            </li>
          </ul>
        </form>
        <p className="group-foot">{TIER_HELP[tier]}</p>
        <p className="group-foot">
          {atLimit
            ? `This bot has ${LIMITS.keysPerBot} extra keys. Revoke one to mint another.`
            : `Up to ${LIMITS.keysPerBot} extra keys per bot.`}
        </p>

        {revoked.length ? (
          <>
            <p className="group-label">Revoked</p>
            <ul className="group key-list">
              {revoked.map((key) => (
                <li className="key-row" key={key.id}>
                  <div className="key-row-inner">
                    <div className="cell cell-botkey is-revoked">
                      <span className="cell-stack">
                        <span className="cell-strong">{key.label ?? "Unnamed Key"}</span>
                        <span className="cell-sub mono"><Masked keyView={key} /></span>
                      </span>
                      <span className="cell-value state-revoked">Revoked {key.revoked_at ? keyWhen(key.revoked_at) : ""}</span>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          </>
        ) : null}

        {error ? (
          <p className="field-error" role="alert">
            {error}
          </p>
        ) : null}
      </div>
      <ConfirmSheet
        open={revoking !== null}
        title={revoking ? revokeTitle(revoking) : "Revoke This Key?"}
        body={typo("The key stops working at once. Other keys for this bot keep working.")}
        confirmLabel="Revoke"
        tone="destructive"
        onCancel={() => setRevoking(null)}
        onConfirm={() => {
          const key = revoking;
          setRevoking(null);
          if (key) void revoke(key);
        }}
      />
    </div>
  );
}
