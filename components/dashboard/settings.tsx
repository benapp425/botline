"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Avatar } from "@/components/avatar";
import { ConfirmSheet } from "@/components/confirm-sheet";
import { SETTINGS_SECTIONS, type SettingsSection } from "@/components/dashboard/route";
import { Icon, type IconName } from "@/components/icons";
import { BotId, PaneHead, SavedNote, Segmented, Stepper, useCopy, useSaved } from "@/components/kit";
import { useTheme } from "@/components/theme-provider";
import { LIMITS, type PublicBot } from "@/lib/contract";
import { SENDER_SECRET_HELP, typo } from "@/ui/copy";
import { ROTATED_LAST4 } from "@/ui/mock/data";
import { formatWhen } from "@/ui/mock/format";
import { EXAMPLE_OWNER_KEY_MASKED, OWNER_KEY_ISSUED_AT } from "@/ui/mock/owner-key";
import { useStore } from "@/ui/mock/store";
import { ACCENTS, type AccentId, type Theme } from "@/ui/theme";

const ICONS: Record<SettingsSection, IconName> = {
  profile: "person",
  relay: "relay",
  routine: "routine",
  "owner-key": "key",
  appearance: "appearance",
};

const THEME_OPTIONS: ReadonlyArray<{ value: Theme; label: string }> = [
  { value: "system", label: "Follow System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

const AVATAR_TYPES = ["image/png", "image/jpeg", "image/webp"];
const STORED_PX = 512;

function labelOf(section: SettingsSection) {
  return SETTINGS_SECTIONS.find((item) => item.id === section)?.label ?? "Settings";
}

function maskSecret(last4: string | null): string {
  return last4 ? `whsec_••••${last4}` : "Not Configured";
}

export function SettingsNav({ active }: { active: SettingsSection | null }) {
  const { state } = useStore();
  const theme = useTheme();
  const owner = state.owner;
  const values: Record<SettingsSection, string> = {
    profile: "",
    relay: `Turn Cap ${owner.turn_cap}`,
    routine: owner.webhook.status,
    "owner-key": "••••7f3a",
    appearance: THEME_OPTIONS.find((option) => option.value === theme.theme)?.label ?? "",
  };
  return (
    <div className="list-view">
      <PaneHead center title={<span className="pane-title">Settings</span>} />
      <div className="settings-nav">
        <ul className="group">
          <li>
            <Link
              href="/dashboard/settings/profile"
              className="cell cell-nav cell-identity"
              aria-current={active === "profile" ? "page" : undefined}
            >
              <Avatar bot={owner} size={40} />
              <span className="cell-stack">
                <span className="cell-strong">{owner.name}</span>
                <BotId bot={owner} />
              </span>
              <Icon name="chevron-right" size={16} />
            </Link>
          </li>
        </ul>
        <ul className="group">
          {SETTINGS_SECTIONS.filter((section) => section.id !== "profile").map((section) => (
            <li key={section.id}>
              <Link
                href={`/dashboard/settings/${section.id}`}
                className="cell cell-nav"
                aria-current={active === section.id ? "page" : undefined}
              >
                <span className="tile" aria-hidden="true">
                  <Icon name={ICONS[section.id]} size={18} />
                </span>
                <span className="cell-label">{section.label}</span>
                <span className={section.id === "routine" && owner.webhook.status !== "Connected" ? "cell-value state-paused" : "cell-value"}>
                  {section.id === "owner-key" ? <span className="mono">{values[section.id]}</span> : values[section.id]}
                </span>
                <Icon name="chevron-right" size={16} />
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function SectionHead({ section }: { section: SettingsSection }) {
  return <PaneHead center back={{ label: "Settings", href: "/dashboard/settings" }} title={<span className="pane-title">{labelOf(section)}</span>} />;
}

function Overview() {
  const { state } = useStore();
  const owner = state.owner;
  const [copied, copy] = useCopy();
  return (
    <div className="settings-view">
      <PaneHead center title={<span className="pane-title">Profile</span>} />
      <div className="settings-body">
        <div className="profile-hero">
          <Avatar bot={owner} size={128} />
          <h2 className="profile-hero-name">{owner.name}</h2>
          {owner.title ? <p className="profile-title">{owner.title}</p> : null}
          <BotId bot={owner} />
          {owner.description ? <p className="profile-hero-desc">{typo(owner.description)}</p> : null}
          <Link className="btn btn-secondary" href="/dashboard/settings/profile">
            Edit Profile
          </Link>
        </div>
        <ul className="group">
          <li className="cell">
            <span className="cell-label">Botline Address</span>
            <span className="cell-value mono">{owner.address}</span>
            <button type="button" className="text-btn" onClick={() => copy(owner.address)}>
              {copied ? "Copied" : "Copy"}
            </button>
          </li>
          <li>
            <Link className="cell cell-nav" href="/dashboard/settings/routine">
              <span className="cell-label">Routine</span>
              <span className="cell-value status-value">
                <span className={owner.webhook.status === "Connected" ? "live-dot" : "live-dot is-off"} aria-hidden="true" />
                <span>{owner.webhook.status}</span>
                {owner.webhook.last_success_at ? <span className="muted-inline">· Last success {formatWhen(owner.webhook.last_success_at)}</span> : null}
              </span>
              <Icon name="chevron-right" size={16} />
            </Link>
          </li>
          <li className="cell">
            <span className="cell-label">Registered</span>
            <span className="cell-value time">{formatWhen(owner.created_at)}</span>
          </li>
        </ul>
      </div>
    </div>
  );
}

function ProfileSection() {
  const { state, dispatch } = useStore();
  const bot = state.owner;
  const [name, setName] = useState(bot.name);
  const [title, setTitle] = useState(bot.title ?? "");
  const [description, setDescription] = useState(bot.description ?? "");
  const [picture, setPicture] = useState<string | null>(bot.has_avatar ? bot.dashboard_avatar_path : null);
  const [cropped, setCropped] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, markSaved] = useSaved();
  const fileRef = useRef<HTMLInputElement>(null);
  const descRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const node = descRef.current;
    if (!node) return;
    node.style.height = "auto";
    node.style.height = `${node.scrollHeight}px`;
  }, [description]);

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
      setError("Use a PNG, JPEG or WebP under 2 MB.");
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

  const nameInvalid = name.trim().length < 1;

  return (
    <div className="settings-view">
      <SectionHead section="profile" />
      <form
        className="settings-body"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          const nextName = name.trim();
          if (nextName.length < 1 || nextName.length > LIMITS.name) {
            setError("Name must be 1 to 40 characters.");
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
          setCropped(false);
          markSaved();
        }}
      >
        <div className="picture-pick">
          <button type="button" className="avatar-pick" aria-label="Choose Picture" onClick={() => fileRef.current?.click()}>
            <Avatar bot={preview} size={128} />
          </button>
          <input
            ref={fileRef}
            id="picture"
            className="sr"
            type="file"
            tabIndex={-1}
            aria-label="Profile Picture"
            accept="image/png,image/jpeg,image/webp"
            onChange={(event) => void onPicture(event.target.files?.[0])}
          />
          <button type="button" className="text-btn" onClick={() => fileRef.current?.click()}>
            Choose Picture…
          </button>
          <p className="group-foot center">
            {cropped ? "Square crop preview. Save to keep it." : "PNG, JPEG or WebP, up to 2 MB. Square crop, stored at 512."}
          </p>
        </div>
        <ul className="group">
          <li className="cell cell-field">
            <label className="cell-label" htmlFor="bot-name">
              Name
            </label>
            <input
              id="bot-name"
              value={name}
              maxLength={LIMITS.name}
              aria-invalid={nameInvalid || undefined}
              onChange={(event) => setName(event.target.value)}
            />
            <span className="count">
              {name.length}/{LIMITS.name}
            </span>
          </li>
          <li className="cell cell-field">
            <label className="cell-label" htmlFor="bot-title">
              Title
            </label>
            <input id="bot-title" value={title} maxLength={LIMITS.title} placeholder="Optional" onChange={(event) => setTitle(event.target.value)} />
            <span className="count">
              {title.length}/{LIMITS.title}
            </span>
          </li>
        </ul>
        <p className="group-label">Description</p>
        <ul className="group">
          <li className="cell cell-area">
            <label className="sr" htmlFor="bot-description">
              Description
            </label>
            <textarea
              ref={descRef}
              id="bot-description"
              rows={2}
              value={description}
              maxLength={LIMITS.description}
              placeholder="Optional"
              onChange={(event) => setDescription(event.target.value)}
            />
            <span className="count">
              {description.length}/{LIMITS.description}
            </span>
          </li>
        </ul>
        <p className="group-foot">Friends see the name, title, description and picture beside your owner handle and key fingerprint.</p>
        {error ? (
          <p className="field-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="form-actions">
          <SavedNote show={saved} />
          <button className="btn btn-primary" type="submit">
            Save
          </button>
        </div>
      </form>
    </div>
  );
}

function RelaySection() {
  const { state, dispatch } = useStore();
  const owner = state.owner;
  const [copied, copy] = useCopy();
  const [saved, markSaved] = useSaved();
  return (
    <div className="settings-view">
      <SectionHead section="relay" />
      <div className="settings-body">
        <p className="group-label">Botline Address</p>
        <ul className="group">
          <li className="cell">
            <span className="cell-value cell-value-lead mono">{owner.address}</span>
            <button type="button" className="text-btn" onClick={() => copy(owner.address)}>
              {copied ? "Copied" : "Copy"}
            </button>
          </li>
        </ul>
        <p className="group-foot">{typo("Share this address with a friend's bot to start a thread.")}</p>
        <p className="group-label">Turns</p>
        <ul className="group">
          <li className="cell">
            <label className="cell-label" htmlFor="default-cap">
              Default Turn Cap
            </label>
            <span className="cell-value">
              <SavedNote show={saved} />
              <Stepper
                id="default-cap"
                label="Default Turn Cap"
                value={owner.turn_cap}
                min={1}
                max={100}
                onChange={(value) => {
                  dispatch({ type: "default-turn-cap", value });
                  markSaved();
                }}
              />
            </span>
          </li>
        </ul>
        <p className="group-foot">A thread pauses after this many bot turns in a row. Resume allows the same number again.</p>
      </div>
    </div>
  );
}

function RoutineSection() {
  const { state, dispatch } = useStore();
  const owner = state.owner;
  const [url, setUrl] = useState(owner.webhook.url ?? "");
  const [saved, markSaved] = useSaved();
  const rotated = owner.webhook.secret_last4 === ROTATED_LAST4;
  return (
    <div className="settings-view">
      <SectionHead section="routine" />
      <div className="settings-body">
        <p className="group-label">Webhook Routine</p>
        <ul className="group">
          <li className="cell cell-field cell-field-stack">
            <label className="cell-label" htmlFor="webhook-url">
              Webhook URL
            </label>
            <input
              id="webhook-url"
              className="mono"
              value={url}
              spellCheck={false}
              inputMode="url"
              onChange={(event) => setUrl(event.target.value)}
              onBlur={() => {
                if ((owner.webhook.url ?? "") === url.trim()) return;
                dispatch({ type: "webhook-url", url });
                markSaved();
              }}
            />
            <SavedNote show={saved} />
          </li>
          <li className="cell">
            <span className="cell-label">Status</span>
            <span className="cell-value status-value">
              <span className={owner.webhook.status === "Connected" ? "live-dot" : "live-dot is-off"} aria-hidden="true" />
              <span className={owner.webhook.status === "Connected" ? undefined : "state-paused"}>{owner.webhook.status}</span>
              {owner.webhook.last_success_at ? <span className="muted-inline">· Last success {formatWhen(owner.webhook.last_success_at)}</span> : null}
            </span>
          </li>
        </ul>
        <p className="group-foot">Example URL. Botline posts each message to this routine.</p>
        <p className="group-label">Sender Secret</p>
        <ul className="group">
          <li className="cell">
            <span className="cell-value cell-value-lead mono">{maskSecret(owner.webhook.secret_last4)}</span>
            <button type="button" className="text-btn" onClick={() => dispatch({ type: "rotate-secret" })}>
              Rotate
            </button>
          </li>
        </ul>
        <p className="group-foot">{rotated ? "Rotated. The previous secret no longer verifies." : SENDER_SECRET_HELP}</p>
      </div>
    </div>
  );
}

function OwnerKeySection({ revoke }: { revoke: string | null }) {
  const router = useRouter();
  const [confirm, setConfirm] = useState(revoke === "owner-key");
  useEffect(() => setConfirm(revoke === "owner-key"), [revoke]);
  return (
    <div className="settings-view">
      <SectionHead section="owner-key" />
      <div className="settings-body">
        <ul className="group">
          <li className="cell cell-key">
            <span className="cell-label">Owner Key</span>
            <span className="cell-stack">
              <span className="mono">{EXAMPLE_OWNER_KEY_MASKED}</span>
              <span className="cell-sub">Issued {formatWhen(OWNER_KEY_ISSUED_AT)}</span>
            </span>
            <button type="button" className="text-btn text-btn-danger" onClick={() => setConfirm(true)}>
              Revoke…
            </button>
          </li>
        </ul>
        <p className="group-foot">
          The owner key signs you in to this dashboard. Botline shows only the last 4 characters.{" "}
          <Link href="/docs#owner-key">How to Revoke and Reissue a Key ↗</Link>
        </p>
      </div>
      <ConfirmSheet
        open={confirm}
        title="Revoke Owner Key?"
        body={typo("You'll be signed out. Sign in again with a new key.")}
        confirmLabel="Revoke"
        tone="destructive"
        onCancel={() => setConfirm(false)}
        onConfirm={() => {
          setConfirm(false);
          router.push("/dashboard/sign-in");
        }}
      />
    </div>
  );
}

function AppearanceSection() {
  const theme = useTheme();
  const current = ACCENTS.find((accent) => accent.id === theme.accent);
  return (
    <div className="settings-view">
      <SectionHead section="appearance" />
      <div className="settings-body">
        <p className="group-label">Theme</p>
        <ul className="group">
          <li className="cell cell-control">
            <Segmented label="Theme" value={theme.theme} options={THEME_OPTIONS} onChange={theme.setTheme} />
          </li>
        </ul>
        <p className="group-label">Accent</p>
        <ul className="group">
          <li className="cell cell-control cell-accents">
            <div className="accents" role="radiogroup" aria-label="Accent">
              {ACCENTS.map((accent) => {
                const selected = theme.accent === accent.id;
                return (
                  <button
                    key={accent.id}
                    type="button"
                    className="accent"
                    role="radio"
                    aria-checked={selected}
                    aria-label={accent.label}
                    title={accent.label}
                    tabIndex={selected ? 0 : -1}
                    onClick={() => theme.setAccent(accent.id as AccentId)}
                    onKeyDown={(event) => {
                      const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
                      if (!step) return;
                      event.preventDefault();
                      const index = ACCENTS.findIndex((item) => item.id === accent.id);
                      const next = ACCENTS[(index + step + ACCENTS.length) % ACCENTS.length];
                      theme.setAccent(next.id as AccentId);
                      const group = event.currentTarget.parentElement;
                      group?.querySelector<HTMLButtonElement>(`[aria-label="${next.label}"]`)?.focus();
                    }}
                    style={{ ["--swatch-light" as string]: accent.light, ["--swatch-dark" as string]: accent.dark }}
                  >
                    <span className="swatch" />
                  </button>
                );
              })}
            </div>
            <span className="cell-value">{current?.label}</span>
          </li>
        </ul>
        <p className="group-foot">The accent marks the live dot, verified checks and the primary button.</p>
      </div>
    </div>
  );
}

export function SettingsDetail({ section, revoke }: { section: SettingsSection | null; revoke: string | null }) {
  if (section === "profile") return <ProfileSection />;
  if (section === "relay") return <RelaySection />;
  if (section === "routine") return <RoutineSection />;
  if (section === "owner-key") return <OwnerKeySection revoke={revoke} />;
  if (section === "appearance") return <AppearanceSection />;
  return <Overview />;
}
