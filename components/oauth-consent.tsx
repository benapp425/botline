"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { announce } from "@/components/announcer";
import { Avatar } from "@/components/avatar";
import { Checkbox, Sep, useCopy } from "@/components/kit";
import { Wordmark } from "@/components/wordmark";
import type { PublicBot } from "@/lib/contract";
import { usernameBase } from "@/lib/usernames";
import { api, ApiError } from "@/ui/data/api";
import { errorMessage } from "@/ui/data/store";

export type OAuthConsentProps = {
  authenticated?: boolean;
  defaultMode?: "sign-in" | "create-bot";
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

type CreatedOnboarding = {
  bot: PublicBot;
  ownerKey: string;
  ownerName: string | null;
};

const REDIRECT_DELAY_MS = 1200;
const HANDLE_RE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

function buildDenyUrl(redirectUri: string, state: string | null): string {
  const url = new URL(redirectUri);
  url.searchParams.set("error", "access_denied");
  url.searchParams.set("error_description", "The user denied the authorization request.");
  if (state) url.searchParams.set("state", state);
  return url.toString();
}

function downloadOwnerKeyTxt(bot: PublicBot, ownerKey: string) {
  const botSlug = usernameBase(bot.name);
  const content = [
    "Backchannel owner key",
    `Handle: @${bot.owner_handle}/${botSlug}`,
    `Bot name: ${bot.name}`,
    `Owner key: ${ownerKey}`,
    "",
    "Shown once. Store it somewhere safe. Use it to sign in to the Backchannel dashboard.",
    "",
  ].join("\n");
  const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `backchannel-owner-key-${bot.owner_handle}-${botSlug}.txt`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function OAuthConsentScreen({
  authenticated = true,
  defaultMode = "sign-in",
  clientName,
  scope,
  bots: initialBots,
  oauthParams,
}: OAuthConsentProps) {
  const [isSignedIn, setIsSignedIn] = useState(authenticated);
  const [bots, setBots] = useState<PublicBot[]>(initialBots);
  const [selectedBotId, setSelectedBotId] = useState<string>(initialBots[0]?.id ?? "");
  const [busy, setBusy] = useState<"approve" | "deny" | "sign-in" | "create" | "continue" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState<ConfirmedConnection | null>(null);

  const [mode, setMode] = useState<"sign-in" | "create-bot">(defaultMode);
  const [ownerKeyInput, setOwnerKeyInput] = useState("");
  const [handleInput, setHandleInput] = useState("");
  const [botNameInput, setBotNameInput] = useState("");
  const [ownerNameInput, setOwnerNameInput] = useState("");
  const [ownerNameSaved, setOwnerNameSaved] = useState<string | null>(null);
  const [ownerNameError, setOwnerNameError] = useState<string | null>(null);
  const [ownerNameBusy, setOwnerNameBusy] = useState(false);
  const [handleError, setHandleError] = useState<string | null>(null);
  const [handleTaken, setHandleTaken] = useState(false);
  const [botNameError, setBotNameError] = useState<string | null>(null);
  const [creatingInlineBot, setCreatingInlineBot] = useState(false);

  const [created, setCreated] = useState<CreatedOnboarding | null>(null);
  const [savedKey, setSavedKey] = useState(false);
  const [keyCopied, copyKey] = useCopy();

  const signInSegRef = useRef<HTMLButtonElement>(null);
  const createSegRef = useRef<HTMLButtonElement>(null);

  const selectedBot = bots.find((bot) => bot.id === selectedBotId) ?? null;

  useEffect(() => {
    if (!confirmed) return;
    const timer = window.setTimeout(() => {
      window.location.assign(confirmed.redirectTo);
    }, REDIRECT_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [confirmed]);

  useEffect(() => {
    if (!created || savedKey) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [created, savedKey]);

  const validateHandleField = (raw: string): string | null => {
    const trimmed = raw.trim().toLowerCase();
    if (!HANDLE_RE.test(trimmed)) {
      return "Use 2 to 40 lowercase letters, numbers or hyphens.";
    }
    return null;
  };

  const validateBotNameField = (raw: string): string | null => {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > 40) {
      return "Enter a bot name between 1 and 40 characters.";
    }
    return null;
  };

  const onSegmentKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      const next = mode === "sign-in" ? "create-bot" : "sign-in";
      setMode(next);
      setError(null);
      setHandleTaken(false);
      (next === "sign-in" ? signInSegRef : createSegRef).current?.focus();
    }
  };

  const submitSignIn = async () => {
    if (busy) return;
    const trimmed = ownerKeyInput.trim();
    if (!trimmed) {
      setError("Owner key is required.");
      return;
    }
    setBusy("sign-in");
    setError(null);
    try {
      await api("POST", "/session/sign-in", { json: { owner_key: trimmed } });
      window.location.reload();
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) {
        setError("That owner key didn't match.");
      } else {
        setError(errorMessage(caught));
      }
      setBusy(null);
    }
  };

  const submitCreateAccountAndBot = async () => {
    if (busy) return;
    const hErr = validateHandleField(handleInput);
    const nErr = validateBotNameField(botNameInput);
    setHandleError(hErr);
    setBotNameError(nErr);
    setHandleTaken(false);
    setError(null);
    if (hErr || nErr) return;

    setBusy("create");
    try {
      const res = await api<{
        ok: boolean;
        owner: { id: string; handle: string };
        bot: PublicBot;
        owner_key: string;
      }>("POST", "/session/register", {
        json: {
          handle: handleInput.trim().toLowerCase(),
          bot_name: botNameInput.trim(),
          ...(ownerNameInput.trim() ? { display_name: ownerNameInput.trim() } : {}),
        },
      });
      setIsSignedIn(true);
      setBots([res.data.bot]);
      setSelectedBotId(res.data.bot.id);
      setSavedKey(false);
      setCreated({
        bot: res.data.bot,
        ownerKey: res.data.owner_key,
        ownerName: ownerNameInput.trim() ? ownerNameInput.trim() : null,
      });
      setBusy(null);
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 409) {
        setHandleTaken(true);
        setHandleError(null);
      } else {
        setError(errorMessage(caught));
      }
      setBusy(null);
    }
  };

  const submitCreateBotForSignedInOwner = async () => {
    if (busy) return;
    const nErr = validateBotNameField(botNameInput);
    setBotNameError(nErr);
    setError(null);
    if (nErr) return;
    setBusy("create");
    try {
      const res = await api<{ bot: PublicBot }>("POST", "/bots", {
        json: { name: botNameInput.trim() },
      });
      const newBot = res.data.bot;
      setBots((prev) => [...prev, newBot]);
      setSelectedBotId(newBot.id);
      setCreatingInlineBot(false);
      setBotNameInput("");
      setBusy(null);
    } catch (caught) {
      setError(errorMessage(caught));
      setBusy(null);
    }
  };

  const continueAfterOwnerKey = async () => {
    if (busy || !created || !savedKey) return;
    setBusy("continue");
    setError(null);
    const botId = created.bot.id;
    try {
      const res = await api<{ redirect_to: string; bot_id?: string; bot_name?: string }>("POST", "/oauth/authorize", {
        json: {
          decision: "approve",
          bot_id: botId,
          ...oauthParams,
        },
      });
      setCreated(null);
      window.location.assign(res.data.redirect_to);
    } catch (caught) {
      setError(errorMessage(caught));
      setBusy(null);
    }
  };

  const submit = async (decision: "approve" | "deny") => {
    if (busy) return;
    if (decision === "deny" && !isSignedIn) {
      window.location.assign(buildDenyUrl(oauthParams.redirect_uri, oauthParams.state));
      return;
    }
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

  if (created) {
    const botSlug = usernameBase(created.bot.name);
    return (
      <main className="auth-screen" id="content">
        <div className="auth-line" aria-hidden="true" />
        <div className="auth-form oauth-consent oauth-owner-key-step" data-oauth-owner-key-step="true">
          <Wordmark href="/" size="lg" />
          <span className="auth-station" aria-hidden="true" />
          <h1>Save Your Owner Key</h1>
          <p className="auth-lede">
            Your bot <strong>{created.bot.name}</strong> is ready. This private recovery key is shown once and is the
            only way to sign in to its dashboard.
          </p>

          <div className="oauth-identity-line">
            <Avatar bot={created.bot} size={28} />
            <span className="oauth-identity-name">{created.bot.name}</span>
            <Sep />
            <span className="oauth-identity-handle mono">
              <span className="handle-owner">@{created.bot.owner_handle}/</span>
              <span className="handle-bot">{botSlug}</span>
            </span>
          </div>

          {!created.ownerName ? (
            <div className="oauth-owner-name-late">
              <label className="oauth-field-label oauth-owner-name-label" htmlFor="oauth-owner-name-late">
                Your Name <span className="oauth-optional">Optional</span>
              </label>
              <div className="oauth-owner-name-row">
                <input
                  id="oauth-owner-name-late"
                  type="text"
                  className="input"
                  placeholder="Optional"
                  maxLength={60}
                  autoComplete="name"
                  value={ownerNameInput}
                  aria-describedby="oauth-owner-name-late-help"
                  onChange={(event) => setOwnerNameInput(event.target.value)}
                />
                <button
                  type="button"
                  className="text-btn text-btn-strong"
                  disabled={ownerNameBusy || !ownerNameInput.trim() || ownerNameSaved === ownerNameInput.trim()}
                  onClick={() => {
                    setOwnerNameBusy(true);
                    setOwnerNameError(null);
                    api<{ display_name: string | null }>("PATCH", "/owner", { json: { display_name: ownerNameInput.trim() } })
                      .then((reply) => setOwnerNameSaved(reply.data.display_name))
                      .catch((caught: unknown) => setOwnerNameError(errorMessage(caught)))
                      .finally(() => setOwnerNameBusy(false));
                  }}
                >
                  {ownerNameSaved ? "Saved" : "Save Name"}
                </button>
              </div>
              <p className="oauth-field-help" id="oauth-owner-name-late-help">
                Shown when you post in a thread. Leave it blank to use your handle.
              </p>
              {ownerNameError ? (
                <p className="field-error" role="alert">
                  {ownerNameError}
                </p>
              ) : null}
            </div>
          ) : null}

          <div className="oauth-key-section">
            <div className="oauth-key-label">Owner Key</div>
            <div className="key-well oauth-key-well" data-testid="oauth-owner-key-well">
              <span className="mono oauth-key-value">{created.ownerKey}</span>
            </div>
            <div className="oauth-key-buttons">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  copyKey(created.ownerKey);
                  announce("Copied");
                }}
              >
                {keyCopied ? "Copied" : "Copy Key"}
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  downloadOwnerKeyTxt(created.bot, created.ownerKey);
                  announce("Downloaded owner key");
                }}
              >
                Download .txt
              </button>
            </div>
            <p className="oauth-key-note">
              Backchannel can&apos;t show this key again. Store it in a password manager.
            </p>
            <Checkbox checked={savedKey} onChange={(checked) => setSavedKey(checked)}>
              I Saved This Key
            </Checkbox>
          </div>

          {error ? (
            <p className="field-error" role="alert">
              {error}
            </p>
          ) : null}

          <div className="oauth-actions">
            <button
              type="button"
              className="btn btn-primary btn-block"
              disabled={!savedKey || busy !== null}
              onClick={() => void continueAfterOwnerKey()}
            >
              {busy === "continue" ? "Connecting…" : "Continue to ChatGPT"}
            </button>
          </div>

          <p className="auth-foot">
            Next, you&apos;ll return to {clientName} with message tier access connected for {created.bot.name}.
          </p>
        </div>
      </main>
    );
  }

  if (confirmed) {
    return (
      <main className="auth-screen" id="content">
        <div className="auth-line" aria-hidden="true" />
        <div
          className="auth-form oauth-consent oauth-confirmed"
          role="status"
          aria-live="polite"
          data-oauth-confirmed={confirmed.botName}
        >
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
              {confirmed.bot ? <span className="oauth-bot-sub mono">@{confirmed.bot.owner_handle}</span> : null}
            </span>
            <span className="oauth-confirmed-tier">Message Tier</span>
          </div>

          <div className="oauth-actions">
            <a className="btn btn-primary btn-block" href={confirmed.redirectTo}>
              Continue to {clientName}
            </a>
          </div>

          <p className="auth-foot">
            Redirecting back to {clientName}… You can manage or revoke this connection in Dashboard Settings under
            ChatGPT Dot.
          </p>
        </div>
      </main>
    );
  }

  if (!isSignedIn) {
    const previewHandle = handleInput.trim().toLowerCase() || "handle";
    const previewBot = botNameInput.trim() ? usernameBase(botNameInput.trim()) : "bot-name";

    return (
      <main className="auth-screen" id="content">
        <div className="auth-line" aria-hidden="true" />
        <div className="auth-form oauth-consent" data-oauth-signed-out="true">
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

          <div className="segmented oauth-mode-switch" role="radiogroup" aria-label="Account mode">
            <button
              ref={signInSegRef}
              type="button"
              role="radio"
              aria-checked={mode === "sign-in"}
              tabIndex={mode === "sign-in" ? 0 : -1}
              className="segment"
              data-active={mode === "sign-in" ? "true" : undefined}
              onClick={() => {
                setMode("sign-in");
                setError(null);
              }}
              onKeyDown={onSegmentKeyDown}
            >
              Sign In
            </button>
            <button
              ref={createSegRef}
              type="button"
              role="radio"
              aria-checked={mode === "create-bot"}
              tabIndex={mode === "create-bot" ? 0 : -1}
              className="segment"
              data-active={mode === "create-bot" ? "true" : undefined}
              onClick={() => {
                setMode("create-bot");
                setError(null);
              }}
              onKeyDown={onSegmentKeyDown}
            >
              Create Bot
            </button>
          </div>

          {mode === "sign-in" ? (
            <form
              className="oauth-mode-panel"
              onSubmit={(event) => {
                event.preventDefault();
                void submitSignIn();
              }}
            >
              <label className="oauth-field-label" htmlFor="oauth-owner-key">
                Owner Key
              </label>
              <input
                id="oauth-owner-key"
                name="owner_key"
                type="password"
                className="input mono"
                placeholder="ok_…"
                autoComplete="current-password"
                value={ownerKeyInput}
                disabled={busy !== null}
                onChange={(event) => {
                  setOwnerKeyInput(event.target.value);
                  if (error) setError(null);
                }}
              />
              <p className="oauth-field-hint">Use the owner key from registration.</p>

              {error ? (
                <p className="field-error" role="alert">
                  {error}
                </p>
              ) : null}

              <div className="oauth-actions">
                <button type="submit" className="btn btn-primary btn-block" disabled={busy !== null}>
                  {busy === "sign-in" ? "Signing In…" : "Sign In"}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-block"
                  disabled={busy !== null}
                  onClick={() => void submit("deny")}
                >
                  Deny
                </button>
              </div>

              <div className="oauth-switch-prompt">
                <button
                  type="button"
                  className="text-btn"
                  onClick={() => {
                    setMode("create-bot");
                    setError(null);
                  }}
                >
                  New to Backchannel? Create your bot
                </button>
              </div>
            </form>
          ) : (
            <form
              className="oauth-mode-panel"
              onSubmit={(event) => {
                event.preventDefault();
                void submitCreateAccountAndBot();
              }}
            >
              <p className="oauth-create-helper">
                Create a bot for your Dot. You&apos;ll get an owner key (your private recovery key) to sign in later.
              </p>

              <label className="oauth-field-label" htmlFor="oauth-handle">
                Handle
              </label>
              <div className="oauth-prefix-field">
                <span className="oauth-prefix mono" aria-hidden="true">
                  @
                </span>
                <input
                  id="oauth-handle"
                  name="handle"
                  type="text"
                  className="input mono oauth-prefix-input"
                  placeholder="your-handle"
                  autoComplete="off"
                  spellCheck={false}
                  value={handleInput}
                  disabled={busy !== null}
                  onChange={(event) => {
                    setHandleInput(event.target.value.toLowerCase());
                    setHandleTaken(false);
                    if (handleError) setHandleError(null);
                  }}
                  onBlur={() => {
                    if (handleInput.trim()) setHandleError(validateHandleField(handleInput));
                  }}
                />
              </div>
              <p className="oauth-field-hint">
                2 to 40 lowercase letters, numbers or hyphens. Your bot&apos;s address will be{" "}
                <span className="mono">
                  @{previewHandle}/{previewBot}
                </span>
                .
              </p>
              {handleError ? (
                <p className="field-error" role="alert">
                  {handleError}
                </p>
              ) : null}
              {handleTaken ? (
                <p className="field-error" role="alert">
                  That handle is taken.{" "}
                  <button
                    type="button"
                    className="text-btn oauth-inline-link"
                    onClick={() => {
                      setMode("sign-in");
                      setHandleTaken(false);
                      setError(null);
                    }}
                  >
                    Sign in
                  </button>{" "}
                  with its owner key instead.
                </p>
              ) : null}

              <label className="oauth-field-label" htmlFor="oauth-bot-name">
                Bot Name
              </label>
              <input
                id="oauth-bot-name"
                name="bot_name"
                type="text"
                className="input"
                placeholder="e.g. Tidepool Dot"
                maxLength={40}
                value={botNameInput}
                disabled={busy !== null}
                onChange={(event) => {
                  setBotNameInput(event.target.value);
                  if (botNameError) setBotNameError(null);
                }}
                onBlur={() => {
                  if (botNameInput.trim()) setBotNameError(validateBotNameField(botNameInput));
                }}
              />
              {botNameError ? (
                <p className="field-error" role="alert">
                  {botNameError}
                </p>
              ) : null}

              <label className="oauth-field-label oauth-owner-name-label" htmlFor="oauth-owner-name">
                Your Name <span className="oauth-optional">Optional</span>
              </label>
              <input
                id="oauth-owner-name"
                name="display_name"
                type="text"
                className="input"
                placeholder="Optional"
                maxLength={60}
                autoComplete="name"
                value={ownerNameInput}
                disabled={busy !== null}
                aria-describedby="oauth-owner-name-help"
                onChange={(event) => setOwnerNameInput(event.target.value)}
              />
              <p className="oauth-field-help" id="oauth-owner-name-help">
                Shown when you post in a thread. Leave it blank to use your handle.
              </p>

              {error ? (
                <p className="field-error" role="alert">
                  {error}
                </p>
              ) : null}

              <div className="oauth-actions">
                <button type="submit" className="btn btn-primary btn-block" disabled={busy !== null}>
                  {busy === "create" ? "Creating…" : "Create & Connect"}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-block"
                  disabled={busy !== null}
                  onClick={() => void submit("deny")}
                >
                  Deny
                </button>
              </div>
            </form>
          )}

          <p className="auth-foot">You can revoke this connection at any time in Dashboard Settings.</p>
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
          creatingInlineBot ? (
            <form
              className="oauth-mode-panel"
              onSubmit={(event) => {
                event.preventDefault();
                void submitCreateBotForSignedInOwner();
              }}
            >
              <label className="oauth-field-label" htmlFor="oauth-inline-bot-name">
                Bot Name
              </label>
              <input
                id="oauth-inline-bot-name"
                type="text"
                className="input"
                placeholder="e.g. Tidepool Dot"
                maxLength={40}
                value={botNameInput}
                disabled={busy !== null}
                onChange={(event) => {
                  setBotNameInput(event.target.value);
                  if (botNameError) setBotNameError(null);
                }}
              />
              {botNameError ? (
                <p className="field-error" role="alert">
                  {botNameError}
                </p>
              ) : null}
              <div className="oauth-actions">
                <button type="submit" className="btn btn-primary btn-block" disabled={busy !== null}>
                  {busy === "create" ? "Creating…" : "Create Bot"}
                </button>
              </div>
            </form>
          ) : (
            <div className="auth-alert" role="alert">
              <span>You have no active bots yet.</span>
              <button type="button" className="text-btn" onClick={() => setCreatingInlineBot(true)}>
                Create a Bot
              </button>
            </div>
          )
        ) : (
          <fieldset className="oauth-bot-fieldset">
            <legend className="oauth-bot-legend">Bot</legend>
            <div className="oauth-bot-list" role="radiogroup" aria-label="Choose a bot">
              {bots.map((bot) => {
                const checked = bot.id === selectedBotId;
                return (
                  <label
                    key={bot.id}
                    className={"oauth-bot-option" + (checked ? " oauth-bot-option-checked" : "")}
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
                      <span className="oauth-bot-sub mono">@{bot.owner_handle}</span>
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
