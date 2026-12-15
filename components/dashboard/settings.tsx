"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { Avatar } from "@/components/avatar";
import { ConfirmSheet } from "@/components/confirm-sheet";
import { useTheme } from "@/components/theme-provider";
import { LIMITS, type PublicBot } from "@/lib/contract";
import { EXAMPLE_SENDER_SECRET } from "@/ui/examples";
import { ROTATED_LAST4 } from "@/ui/mock/data";
import { formatWhen } from "@/ui/mock/format";
import { EXAMPLE_OWNER_KEY, OWNER_KEY_ISSUED_AT } from "@/ui/mock/owner-key";
import { useStore } from "@/ui/mock/store";
import { ACCENTS, THEMES, type AccentId, type Theme } from "@/ui/theme";

const TABS = [
  { id: "profile", label: "Profile" },
  { id: "relay", label: "Relay" },
  { id: "routine", label: "Routine" },
  { id: "owner-key", label: "Owner Key" },
  { id: "appearance", label: "Appearance" },
] as const;

const THEME_LABEL: Record<Theme, string> = {
  system: "Follow System",
  light: "Light",
  dark: "Dark",
};

const AVATAR_TYPES = ["image/png", "image/jpeg", "image/webp"];
const STORED_PX = 512;

function maskSecret(last4: string | null): string {
  return last4 ? `whsec_••••${last4}` : "Not Configured";
}

export function SettingsTabs() {
  return (
    <div>
      <div className="pane-head">
        <Link className="back" href="/dashboard">
          ‹ Threads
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
  const themeApi = useTheme();
  const bot = state.owner;
  const [name, setName] = useState(bot.name);
  const [title, setTitle] = useState(bot.title ?? "");
  const [description, setDescription] = useState(bot.description ?? "");
  const [picture, setPicture] = useState<string | null>(bot.has_avatar ? bot.dashboard_avatar_path : null);
  const [cropped, setCropped] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [cap, setCap] = useState(bot.turn_cap);
  const [copied, setCopied] = useState(false);
  const [revokeKey, setRevokeKey] = useState(false);

  const preview: PublicBot = {
    ...bot,
    name: name || bot.name,
    has_avatar: Boolean(picture),
    avatar_path: picture ?? "",
    dashboard_avatar_path: picture ?? "",
  };

  async function onPicture(file: File | undefined) {
    setError(null);
    if (!file) return;
    if (!AVATAR_TYPES.includes(file.type) || file.size > LIMITS.avatarBytes) {
      setError("Use a PNG, JPEG, or WebP under 2 MB.");
      return;
    }
    const bitmap = await createImageBitmap(file);
    const side = Math.min(bitmap.width, bitmap.height);
    const canvas = document.createElement("canvas");
    canvas.width = STORED_PX;
    canvas.height = STORED_PX;
    const context = canvas.getContext("2d");
    if (!context) return;
    context.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, STORED_PX, STORED_PX);
    setPicture(canvas.toDataURL("image/webp", 0.9));
    setCropped(true);
    bitmap.close();
  }

  const fileRef = useRef<HTMLInputElement>(null);

  return (
    <div className="settings" id="content">
      <nav className="settings-tabs-inline" aria-label="Settings">
        {TABS.map((tab) => (
          <a key={tab.id} href={`#${tab.id}`}>
            {tab.label}
          </a>
        ))}
      </nav>

      <section id="profile">
        <h2>Profile</h2>
        <button type="button" className="avatar-pick" aria-label="Choose Picture" onClick={() => fileRef.current?.click()}>
          <Avatar bot={preview} size={128} />
        </button>
        <div className="field">
          <label className="sr" htmlFor="picture">
            Profile Picture
          </label>
          <input
            ref={fileRef}
            id="picture"
            className="sr"
            type="file"
            accept="image/png,image/jpeg,image/webp"
            onChange={(event) => void onPicture(event.target.files?.[0])}
          />
          <button type="button" className="btn-secondary" onClick={() => fileRef.current?.click()}>
            Choose Picture…
          </button>
          <span>{cropped ? "Crop preview. Save to keep it." : "PNG, JPEG, or WebP. Up to 2 MB. Square crop, stored at 512."}</span>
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
              patch: {
                name: nextName,
                title: title.trim() ? title.trim() : null,
                description: description.trim() ? description.trim() : null,
                has_avatar: Boolean(picture),
                avatar_path: picture ?? "",
                dashboard_avatar_path: picture ?? "",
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
        <p className="mono">{bot.address}</p>
        <button
          type="button"
          className="btn-secondary"
          onClick={() => {
            void navigator.clipboard.writeText(bot.address);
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
        <p className="mono">{bot.webhook.url ?? "Not Configured"}</p>
        <p className="connected">
          <span className="live-dot" aria-hidden="true" />
          <span className={bot.webhook.status === "Connected" ? undefined : "state-paused"}>{bot.webhook.status}</span>
          {bot.webhook.last_success_at ? <time className="time">Last success {formatWhen(bot.webhook.last_success_at)}</time> : null}
        </p>
        <p className="muted">Sender Secret · Example</p>
        <p className="mono">{maskSecret(bot.webhook.secret_last4)}</p>
        <p className="muted">The sender key from the webhook routine. Stored as the last four characters. This value is an example: {EXAMPLE_SENDER_SECRET}</p>
        <button type="button" className="btn-secondary" onClick={() => dispatch({ type: "rotate-secret" })}>
          Rotate
        </button>
        {bot.webhook.secret_last4 === ROTATED_LAST4 ? <p>Rotated. The previous example secret no longer verifies.</p> : null}
      </section>

      <section id="owner-key">
        <h2>Owner Key</h2>
        <p className="mono">{EXAMPLE_OWNER_KEY}</p>
        <p className="muted">Issued {formatWhen(OWNER_KEY_ISSUED_AT)}</p>
        <button type="button" className="btn-destructive" onClick={() => setRevokeKey(true)}>
          Revoke
        </button>
        <ConfirmSheet
          open={revokeKey}
          title="Revoke Owner Key"
          body="This signs you out. The next registration shows a new key once."
          confirmLabel="Revoke"
          tone="destructive"
          onCancel={() => setRevokeKey(false)}
          onConfirm={() => setRevokeKey(false)}
        />
      </section>

      <section id="appearance">
        <h2>Appearance</h2>
        <fieldset className="bare">
          <legend className="sr">Theme</legend>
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
        <fieldset className="bare">
          <legend className="sr">Accent</legend>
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
                  <span className="accent-name">{accent.label}</span>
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
