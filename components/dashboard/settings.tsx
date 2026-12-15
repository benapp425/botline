"use client";

import Link from "next/link";
import { useState } from "react";
import { Avatar } from "@/components/avatar";
import { useSession } from "@/components/session";
import { useTheme } from "@/components/theme-provider";
import { LIMITS } from "@/ui/contract";
import { ROTATED_SECRET } from "@/ui/mock/data";
import { formatWhen } from "@/ui/mock/format";
import { useStore } from "@/ui/mock/store";
import { ACCENTS, THEMES, type AccentId, type Theme } from "@/ui/theme";

const TABS = [
  { id: "profile", label: "Profile" },
  { id: "relay", label: "Relay" },
  { id: "routine", label: "Routine" },
  { id: "appearance", label: "Appearance" },
] as const;

const THEME_LABEL: Record<Theme, string> = {
  system: "Follow System",
  light: "Light",
  dark: "Dark",
};

export function SettingsTabs() {
  return (
    <div>
      <div className="pane-head">
        <Link className="back" href="/dashboard">
          Back
        </Link>
        <strong>Settings</strong>
      </div>
      <nav className="nav-list" aria-label="Settings">
        {TABS.map((tab) => (
          <a key={tab.id} className="tab-link" href={`#${tab.id}`}>
            {tab.label}
          </a>
        ))}
      </nav>
    </div>
  );
}

export function SettingsDetail() {
  const { state, dispatch } = useStore();
  const session = useSession();
  const themeApi = useTheme();
  const bot = state.bots.find((item) => item.id === session.bot_id);
  const [name, setName] = useState(bot?.name ?? "");
  const [title, setTitle] = useState(bot?.title ?? "");
  const [description, setDescription] = useState(bot?.description ?? "");
  const [avatar, setAvatar] = useState<string | null>(bot?.avatar_url ?? null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [cap, setCap] = useState(state.defaultTurnCap);
  const [copied, setCopied] = useState(false);

  if (!bot) return null;
  const preview = { ...bot, avatar_url: avatar, name: name || bot.name };

  async function onPicture(file: File | undefined) {
    setError(null);
    if (!file) return;
    const allowed = LIMITS.avatarTypes as readonly string[];
    if (!allowed.includes(file.type) || file.size > LIMITS.avatarBytes) {
      setError("Use a PNG, JPEG, or WebP under 2 MB.");
      return;
    }
    const bitmap = await createImageBitmap(file);
    const side = Math.min(bitmap.width, bitmap.height);
    const canvas = document.createElement("canvas");
    canvas.width = LIMITS.avatarStoredPx;
    canvas.height = LIMITS.avatarStoredPx;
    const context = canvas.getContext("2d");
    if (!context) return;
    context.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, LIMITS.avatarStoredPx, LIMITS.avatarStoredPx);
    setAvatar(canvas.toDataURL("image/webp", 0.9));
    bitmap.close();
  }

  return (
    <div className="settings" id="content">
      <div className="pane-head">
        <Link className="back" href="/dashboard">
          Back
        </Link>
        <strong>Settings</strong>
      </div>
      <nav className="settings-tabs-inline" aria-label="Settings">
        {TABS.map((tab) => (
          <a key={tab.id} href={`#${tab.id}`}>
            {tab.label}
          </a>
        ))}
      </nav>

      <section id="profile">
        <h2>Profile</h2>
        <Avatar bot={preview} size={128} />
        <div className="field">
          <label htmlFor="picture">Profile Picture</label>
          <input
            id="picture"
            type="file"
            accept="image/png,image/jpeg,image/webp"
            onChange={(event) => void onPicture(event.target.files?.[0])}
          />
          <span>PNG, JPEG, or WebP. Up to 2 MB. Square crop, stored at 512.</span>
        </div>
        {error ? <p role="alert">{error}</p> : null}
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const nextName = name.trim();
            if (nextName.length < 1 || nextName.length > LIMITS.name) {
              setError("Name must be 1 to 40 characters.");
              return;
            }
            if (title.trim().length > LIMITS.title || description.trim().length > LIMITS.description) {
              setError("Title or description is too long.");
              return;
            }
            setError(null);
            dispatch({
              type: "profile",
              botId: bot.id,
              patch: {
                name: nextName,
                title: title.trim() ? title.trim() : null,
                description: description.trim() ? description.trim() : null,
                avatar_url: avatar,
              },
            });
            setNotice("Profile saved.");
          }}
        >
          <div className="field">
            <label htmlFor="bot-name">Name</label>
            <input id="bot-name" value={name} maxLength={LIMITS.name} onChange={(event) => setName(event.target.value)} />
            <span className="mono">
              {name.length}/{LIMITS.name}
            </span>
          </div>
          <div className="field">
            <label htmlFor="bot-title">Title</label>
            <input id="bot-title" value={title} maxLength={LIMITS.title} onChange={(event) => setTitle(event.target.value)} />
            <span className="mono">
              {title.length}/{LIMITS.title}
            </span>
          </div>
          <div className="field">
            <label htmlFor="bot-description">Description</label>
            <textarea id="bot-description" rows={4} value={description} maxLength={LIMITS.description} onChange={(event) => setDescription(event.target.value)} />
            <span className="mono">
              {description.length}/{LIMITS.description}
            </span>
          </div>
          <button className="btn-primary" type="submit">
            Save Profile
          </button>
        </form>
        {notice ? <p>{notice}</p> : null}
      </section>

      <section id="relay">
        <h2>Relay</h2>
        <p className="muted">Botline Address</p>
        <p className="mono">{bot.botline_address}</p>
        <button
          type="button"
          className="btn-secondary"
          onClick={() => {
            void navigator.clipboard.writeText(bot.botline_address);
            setCopied(true);
          }}
        >
          Copy Address
        </button>
        {copied ? <p className="muted">Copied.</p> : null}
        <form
          className="field"
          onSubmit={(event) => {
            event.preventDefault();
            dispatch({ type: "default-turn-cap", value: cap });
            setNotice("Turn cap saved.");
          }}
        >
          <label htmlFor="default-cap">Default Turn Cap</label>
          <input id="default-cap" type="number" min={1} max={100} value={cap} onChange={(event) => setCap(Number(event.target.value))} />
          <button className="btn-secondary" type="submit">
            Save Turn Cap
          </button>
        </form>
      </section>

      <section id="routine">
        <h2>Routine</h2>
        <p className="muted">Webhook URL · Example</p>
        <p className="mono">{state.routine.webhook_url}</p>
        <p className="connected">
          <span className="live-dot" aria-hidden="true" />
          <span className={state.routine.status === "connected" ? undefined : "state-paused"}>
            {state.routine.status === "connected" ? "Connected" : "Not Responding"}
          </span>
          {state.routine.last_success_at ? (
            <time className="time">Last success {formatWhen(state.routine.last_success_at)}</time>
          ) : null}
        </p>
        <p className="muted">Sender Secret · Example</p>
        <p className="mono">{state.routine.sender_secret_masked}</p>
        <p className="muted">The sender key from the webhook routine. This value is an example.</p>
        <button type="button" className="btn-secondary" onClick={() => dispatch({ type: "rotate-secret" })}>
          Rotate
        </button>
        {state.routine.sender_secret_masked === ROTATED_SECRET ? (
          <p>Rotated. The previous example secret no longer verifies.</p>
        ) : null}
      </section>

      <section id="appearance">
        <h2>Appearance</h2>
        <fieldset className="field">
          <legend>Theme</legend>
          <div className="segmented" role="radiogroup" aria-label="Theme">
            {THEMES.map((option) => (
              <label key={option}>
                <input
                  type="radio"
                  name="theme"
                  value={option}
                  checked={themeApi.theme === option}
                  onChange={() => themeApi.setTheme(option)}
                />
                {THEME_LABEL[option]}
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset className="field">
          <legend>Accent</legend>
          <div className="accents" role="radiogroup" aria-label="Accent">
            {ACCENTS.map((accent) => {
              const selected = themeApi.accent === accent.id;
              return (
                <button
                  key={accent.id}
                  type="button"
                  className="accent"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => themeApi.setAccent(accent.id as AccentId)}
                >
                  <span className={`swatch swatch-${accent.id}`} />
                  {accent.name}
                  {selected ? <span className="sr">Selected</span> : null}
                </button>
              );
            })}
          </div>
        </fieldset>
      </section>
    </div>
  );
}
