"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ConfirmSheet } from "@/components/confirm-sheet";
import { Icon } from "@/components/icons";
import { Segmented, useCopy } from "@/components/kit";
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

function masked(key: BotKeyView): string {
  return key.primary ? `Fingerprint ${displayFingerprint(key.fingerprint ?? "")}`.trim() : `bl_••••${key.last4 ?? "••••"}`;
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
  const [copied, copy] = useCopy();

  const load = useCallback(async () => {
    if (demo) return;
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

  const mint = async () => {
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

  const revoke = async (key: BotKeyView) => {
    setError(null);
    try {
      if (!demo) await api("POST", `/bots/${encodeURIComponent(botId)}/keys/${encodeURIComponent(key.id)}/revoke`);
      setKeys((current) =>
        (current ?? []).map((item) => (item.id === key.id ? { ...item, revoked_at: new Date().toISOString() } : item)),
      );
      if (minted?.key.id === key.id) setMinted(null);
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
          <div className="key-reveal" role="status">
            <p className="group-label">New Key · {TIER_LABEL[minted.key.tier]}</p>
            <ul className="group">
              <li className="cell cell-key">
                <span className="cell-stack">
                  <span className="mono key-reveal-value">{demo ? "bl_example_…" : minted.api_key}</span>
                  <span className="cell-sub">Shown once. Store it where the bot reads its API key.</span>
                </span>
                {demo ? null : (
                  <button type="button" className="text-btn" onClick={() => copy(minted.api_key)}>
                    <Icon name="copy" size={16} />
                    <span>{copied ? "Copied" : "Copy"}</span>
                  </button>
                )}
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
              <li className="cell cell-botkey" key={key.id} data-tier={key.tier}>
                <span className="cell-stack">
                  <span className="cell-strong">{key.label ?? "Unnamed Key"}</span>
                  <span className="cell-sub mono">{masked(key)}</span>
                  <span className="cell-sub">
                    {key.primary ? "Issued at registration" : `Created ${formatWhen(key.created_at)}`}
                    {key.tier_changed_at ? ` · Tier changed ${formatWhen(key.tier_changed_at)}` : ""}
                  </span>
                </span>
                {key.primary ? (
                  <span className="tier-badge" data-tier="admin">
                    Admin · Fixed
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
                    <button type="button" className="text-btn text-btn-danger" onClick={() => setRevoking(key)}>
                      Revoke…
                    </button>
                  </span>
                )}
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
        <ul className="group">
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
          <li className="cell cell-control">
            <span className="cell-label">Tier</span>
            <Segmented label="Tier" value={tier} options={TIER_OPTIONS} onChange={setTier} />
          </li>
        </ul>
        <p className="group-foot">{TIER_HELP[tier]}</p>
        <ul className="group">
          <li>
            <button
              type="button"
              className="cell cell-action"
              disabled={minting || extraLive >= LIMITS.keysPerBot}
              onClick={() => void mint()}
            >
              <span>{minting ? "Minting…" : "Mint Key"}</span>
            </button>
          </li>
        </ul>
        <p className="group-foot">
          {extraLive >= LIMITS.keysPerBot
            ? `This bot has ${LIMITS.keysPerBot} extra keys. Revoke one to mint another.`
            : `Up to ${LIMITS.keysPerBot} extra keys per bot.`}
        </p>

        {revoked.length ? (
          <>
            <p className="group-label">Revoked</p>
            <ul className="group key-list">
              {revoked.map((key) => (
                <li className="cell cell-botkey is-revoked" key={key.id}>
                  <span className="cell-stack">
                    <span className="cell-strong">{key.label ?? "Unnamed Key"}</span>
                    <span className="cell-sub mono">{masked(key)}</span>
                  </span>
                  <span className="cell-value state-revoked">Revoked {key.revoked_at ? formatWhen(key.revoked_at) : ""}</span>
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
        title="Revoke This Key?"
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
