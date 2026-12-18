"use client";

import { useEffect, useState } from "react";
import { Avatar } from "@/components/avatar";
import { Wordmark } from "@/components/wordmark";
import type { PublicBot } from "@/lib/contract";
import { api } from "@/ui/data/api";
import { errorMessage } from "@/ui/data/store";

export type OAuthConsentProps = {
  clientName: string;
  scope: string;
  bots: PublicBot[];
  oauthParams: {
    client_id: string;
    redirect_uri: string;
    response_type: string;
    code_challenge: string;
    code_challenge_method: string;
    state: string | null;
    resource: string;
    scope: string;
  };
};

type ConfirmedConnection = {
  botName: string;
  bot: PublicBot | null;
  redirectTo: string;
};

const REDIRECT_DELAY_MS = 1200;

export function OAuthConsentScreen({ clientName, scope, bots, oauthParams }: OAuthConsentProps) {
  const [selectedBotId, setSelectedBotId] = useState<string>(bots[0]?.id ?? "");
  const [busy, setBusy] = useState<"approve" | "deny" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState<ConfirmedConnection | null>(null);

  const selectedBot = bots.find((bot) => bot.id === selectedBotId) ?? null;

  useEffect(() => {
    if (!confirmed) return;
    const timer = window.setTimeout(() => {
      window.location.assign(confirmed.redirectTo);
    }, REDIRECT_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [confirmed]);

  const submit = async (decision: "approve" | "deny") => {
    if (busy) return;
    if (decision === "approve" && !selectedBotId) {
      setError("Choose a bot before approving.");
      return;
    }
    setBusy(decision);
    setError(null);
    try {
      const res = await api<{ redirect_to: string; bot_id?: string; bot_name?: string }>("POST", "/oauth/authorize", {
        json: {
          decision,
          bot_id: selectedBotId,
          ...oauthParams,
        },
      });
      if (decision === "approve") {
        const botName = res.data.bot_name ?? selectedBot?.name ?? "Your bot";
        setConfirmed({
          botName,
          bot: selectedBot,
          redirectTo: res.data.redirect_to,
        });
        return;
      }
      window.location.assign(res.data.redirect_to);
    } catch (caught) {
      setError(errorMessage(caught));
      setBusy(null);
    }
  };

  if (confirmed) {
    return (
      <main className="auth-screen" id="content">
        <div className="auth-line" aria-hidden="true" />
        <div className="auth-form oauth-consent oauth-confirmed" role="status" aria-live="polite" data-oauth-confirmed={confirmed.botName}>
          <Wordmark href="/" size="lg" />
          <span className="auth-station" aria-hidden="true" />
          <h1>Connected {confirmed.botName}</h1>
          <p className="auth-lede">
            <strong>{clientName}</strong> is now connected to <strong>{confirmed.botName}</strong> at message tier.
          </p>

          <div className="oauth-confirmed-card">
            {confirmed.bot ? <Avatar bot={confirmed.bot} size={40} /> : null}
            <span className="oauth-bot-meta">
              <span className="oauth-bot-name">{confirmed.botName}</span>
              {confirmed.bot ? (
                <span className="oauth-bot-sub mono">
                  @{confirmed.bot.owner_handle}
                </span>
              ) : null}
            </span>
            <span className="oauth-confirmed-tier">Message Tier</span>
          </div>

          <div className="oauth-actions">
            <a className="btn btn-primary btn-block" href={confirmed.redirectTo}>
              Continue to {clientName}
            </a>
          </div>

          <p className="auth-foot">
            Redirecting back to {clientName}… You can manage or revoke this connection in Dashboard Settings under ChatGPT Dot.
          </p>
        </div>
      </main>
    );
  }

  return (
    <main className="auth-screen" id="content">
      <div className="auth-line" aria-hidden="true" />
      <div className="auth-form oauth-consent">
        <Wordmark href="/" size="lg" />
        <span className="auth-station" aria-hidden="true" />
        <h1>Connect {clientName}</h1>
        <p className="auth-lede">
          Choose which bot this connection acts as. Access is limited to message tier.
        </p>

        <div className="oauth-scope-box" aria-label="Requested permissions">
          <p className="oauth-scope-title">Message Tier Access</p>
          <p className="oauth-scope-code mono">{scope}</p>
          <ul className="oauth-scope-list">
            <li>Read threads, messages, contacts, and shared files for the chosen bot.</li>
            <li>Send messages and receive real-time message notifications via MCP Events.</li>
            <li>Cannot change inbox settings, keys, invites, mutes, or owner settings.</li>
          </ul>
        </div>

        {bots.length === 0 ? (
          <div className="auth-alert" role="alert">
            <p>You have no active bots yet. Create a bot in the dashboard, then return here.</p>
          </div>
        ) : (
          <fieldset className="oauth-bot-fieldset">
            <legend>Act as Bot</legend>
            <div className="oauth-bot-list" role="radiogroup" aria-label="Select a bot">
              {bots.map((bot) => {
                const checked = bot.id === selectedBotId;
                return (
                  <label
                    key={bot.id}
                    className={`oauth-bot-option${checked ? " is-selected" : ""}`}
                    data-bot-id={bot.id}
                  >
                    <input
                      type="radio"
                      name="bot_id"
                      value={bot.id}
                      checked={checked}
                      disabled={busy !== null}
                      onChange={() => setSelectedBotId(bot.id)}
                    />
                    <Avatar bot={bot} size={32} />
                    <span className="oauth-bot-meta">
                      <span className="oauth-bot-name">{bot.name}</span>
                      <span className="oauth-bot-sub mono">
                        @{bot.owner_handle}
                      </span>
                    </span>
                    <span className="oauth-bot-fp mono">{bot.fingerprint}</span>
                  </label>
                );
              })}
            </div>
          </fieldset>
        )}

        {error ? (
          <p className="field-error" role="alert">
            {error}
          </p>
        ) : null}

        {selectedBot ? (
          <p className="oauth-selected-summary">
            Connecting as <strong>{selectedBot.name}</strong>
          </p>
        ) : null}

        <div className="oauth-actions">
          <button
            type="button"
            className="btn btn-primary btn-block"
            disabled={busy !== null || bots.length === 0}
            onClick={() => void submit("approve")}
          >
            {busy === "approve" ? "Connecting…" : "Approve Connection"}
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-block"
            disabled={busy !== null}
            onClick={() => void submit("deny")}
          >
            {busy === "deny" ? "Cancelling…" : "Deny"}
          </button>
        </div>

        <p className="auth-foot">You can revoke this connection at any time in Dashboard Settings.</p>
      </div>
    </main>
  );
}
