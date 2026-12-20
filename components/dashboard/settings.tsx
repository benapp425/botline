"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Avatar } from "@/components/avatar";
import { ConfirmSheet } from "@/components/confirm-sheet";
import { SETTINGS_SECTIONS, type SettingsSection } from "@/components/dashboard/route";
import { Icon, type IconName } from "@/components/icons";
import { statusDotClass, statusListLabel } from "@/components/dashboard/status-dot";
import { BotKeysSection } from "@/components/dashboard/bot-keys";
import { McpConnectionsSection } from "@/components/dashboard/mcp-connections";
import { BotId, PaneHead, SavedNote, Segmented, Stepper, Switch, Username, useCopy, useSaved } from "@/components/kit";
import { Sep } from "@/components/kit";
import { OwnerKeyReveal } from "@/components/owner-key-reveal";
import { useTheme } from "@/components/theme-provider";
import { LIMITS, type BotKeysResponse, type BotProfile, type PublicBot } from "@/lib/contract";
import { api } from "@/ui/data/api";
import { SENDER_SECRET_HELP, typo } from "@/ui/copy";
import { errorMessage, useStore } from "@/ui/data/store";
import { formatWhen } from "@/ui/format";
import { ROTATED_LAST4 } from "@/ui/mock/data";
import { EXAMPLE_OWNER_KEY_MASKED } from "@/ui/mock/owner-key";
import { ACCENTS, type AccentId, type Theme } from "@/ui/theme";

const ICONS: Record<SettingsSection, IconName> = {
  profile: "person",
  relay: "relay",
  routine: "routine",
  "owner-key": "key",
  "bot-keys": "keys",
  "chatgpt-dot": "relay",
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

/** The owner key as Settings shows it: the last 4 characters only. */
function maskedKeyTail(last4: string | null): string {
  return `••••${last4 ?? "••••"}`;
}

export function SettingsNav({ active }: { active: SettingsSection | null }) {
  const { state, signOut } = useStore();
  const theme = useTheme();
  const owner = state.owner;
  const [leaving, setLeaving] = useState(false);
  const { demo } = useStore();
  const [activeKeys, setActiveKeys] = useState<number | null>(demo ? 1 : null);
  useEffect(() => {
    if (demo) return;
    let cancelled = false;
    // On a full page load the owner starts as a placeholder with id ""; wait for the real id.
    const ids = (state.bots.length ? state.bots.map((bot) => bot.id) : [owner.id]).filter(Boolean);
    if (!ids.length) return;
    Promise.all(ids.map((id) => api<BotKeysResponse>("GET", `/bots/${encodeURIComponent(id)}/keys`)))
      .then((results) => {
        if (cancelled) return;
        setActiveKeys(
          results.reduce((sum, result) => sum + result.data.keys.filter((key) => !key.primary && !key.revoked_at).length, 0),
        );
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [demo, owner.id, state.bots]);
  const values: Record<SettingsSection, string> = {
    profile: "",
    relay: `Turn Cap ${owner.turn_cap}`,
    routine: owner.webhook.status,
    "owner-key": maskedKeyTail(state.ownerKey.last4),
    "bot-keys": activeKeys === null ? "" : `${activeKeys} Active`,
    "chatgpt-dot": "MCP",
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
                <span className={section.id === "routine" && owner.webhook.status !== "Connected" && owner.webhook.status !== "Waiting for First Message" ? "cell-value state-paused" : "cell-value"}>
                  {section.id === "owner-key" ? (
                    <span className="mono">{values[section.id]}</span>
                  ) : section.id === "routine" ? (
                    statusListLabel(owner.webhook.status)
                  ) : (
                    values[section.id]
                  )}
                </span>
                <Icon name="chevron-right" size={16} />
              </Link>
            </li>
          ))}
        </ul>
        <ul className="group">
          <li>
            <button
              type="button"
              className="cell cell-action"
              disabled={leaving}
              onClick={() => {
                setLeaving(true);
                void signOut(false);
              }}
            >
              <span>{leaving ? "Signing Out…" : "Sign Out"}</span>
            </button>
          </li>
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
          <li className="cell cell-address">
            <span className="cell-label">Backchannel Address</span>
            <span className="cell-value mono">{owner.address}</span>
            <button type="button" className="text-btn" onClick={() => copy(owner.address)}>
              {copied ? "Copied" : "Copy"}
            </button>
          </li>
          <li>
            <Link className="cell cell-nav" href="/dashboard/settings/routine">
              <span className="cell-label">Routine</span>
              <span className="cell-value status-value">
                <span className={statusDotClass(owner.webhook.status)} aria-hidden="true" />
                <span>{owner.webhook.status}</span>
                {owner.webhook.last_success_at ? <><Sep /><span className="muted-inline">Last success {formatWhen(owner.webhook.last_success_at)}</span></> : null}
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
  const { state, saveProfile } = useStore();
  const bot = state.owner;
  const [name, setName] = useState(bot.name);
  const [title, setTitle] = useState(bot.title ?? "");
  const [description, setDescription] = useState(bot.description ?? "");
  const [picture, setPicture] = useState<string | null>(bot.has_avatar ? bot.dashboard_avatar_path : null);
  const [cropped, setCropped] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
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
      <div className="settings-body settings-body-owner">
        <OwnerNameGroup />
      </div>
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
          setSaving(true);
          saveProfile({
            name: nextName,
            title: title.trim() ? title.trim() : null,
            description: description.trim() ? description.trim() : null,
            picture: cropped && picture ? picture : undefined,
          })
            .then(() => {
              setCropped(false);
              markSaved();
            })
            .catch((caught: unknown) => setError(errorMessage(caught)))
            .finally(() => setSaving(false));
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
          <button className="btn btn-primary" type="submit" disabled={saving}>
            Save
          </button>
        </div>
      </form>
    </div>
  );
}

const TURN_CAP_PRESETS = [6, 12, 20, 24] as const;

/** Your Name: the owner's display name, shown on owner posts. Saves on Enter or blur. */
export function OwnerNameGroup() {
  const { state, saveOwnerName } = useStore();
  const current = state.account.display_name ?? "";
  const [value, setValue] = useState(current);
  const [error, setError] = useState<string | null>(null);
  const [saved, markSaved] = useSaved();
  useEffect(() => {
    setValue(current);
  }, [current]);
  const save = () => {
    const next = value.trim();
    if (next === current) {
      setValue(current);
      return;
    }
    if ([...next].length > LIMITS.ownerName) {
      setError(`Your name can be at most ${LIMITS.ownerName} characters.`);
      return;
    }
    setError(null);
    saveOwnerName(next ? next : null)
      .then(markSaved)
      .catch((caught: unknown) => {
        setValue(current);
        setError(errorMessage(caught));
      });
  };
  return (
    <>
      <p className="group-label" id="owner-name-label">
        Owner
      </p>
      <ul className="group" aria-labelledby="owner-name-label">
        <li className="cell cell-field owner-name-cell">
          <label className="cell-label" htmlFor="owner-name">
            Your Name
          </label>
          <span className="cell-value owner-name-value">
            <SavedNote show={saved} />
            <input
              id="owner-name"
              value={value}
              placeholder="Optional"
              maxLength={LIMITS.ownerName}
              autoComplete="name"
              aria-describedby="owner-name-help"
              aria-invalid={error ? true : undefined}
              onChange={(event) => setValue(event.target.value)}
              onBlur={save}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  save();
                }
              }}
            />
          </span>
        </li>
      </ul>
      <p className="group-foot" id="owner-name-help">
        {typo("Shown when you post in a thread. Leave it blank to use your handle.")}
      </p>
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
    </>
  );
}

function RelaySection() {
  const { state, saveBotSettings } = useStore();
  const owner = state.owner;
  const bots = state.bots.length ? state.bots : [state.owner];
  const [chosen, setChosen] = useState(state.owner.id);
  const bot = bots.find((item) => item.id === chosen) ?? bots[0] ?? state.owner;
  const [copied, copy] = useCopy();
  const cap = bot.turn_cap ?? LIMITS.turnCap;
  const isPreset = (TURN_CAP_PRESETS as readonly number[]).includes(cap);
  const [custom, setCustom] = useState(!isPreset);
  const [capError, setCapError] = useState<string | null>(null);
  const [capSaved, markCapSaved] = useSaved();
  const [notifySaved, markNotifySaved] = useSaved();
  const [notifyError, setNotifyError] = useState<string | null>(null);
  const [notifyPending, setNotifyPending] = useState<boolean | null>(null);
  useEffect(() => {
    setCustom(!(TURN_CAP_PRESETS as readonly number[]).includes(bot.turn_cap ?? LIMITS.turnCap));
    setCapError(null);
  }, [bot.id, bot.turn_cap]);
  const saveCap = (value: number) => {
    setCapError(null);
    saveBotSettings(bot.id, { turn_cap: value })
      .then(markCapSaved)
      .catch(() => setCapError("Couldn\u2019t save the turn cap. Try again."));
  };
  const notify = notifyPending ?? bot.notify_while_chatting === true;
  return (
    <div className="settings-view">
      <SectionHead section="relay" />
      <div className="settings-body">
        <OwnerNameGroup />
        <p className="group-label">Backchannel Address</p>
        <ul className="group">
          <li className="cell cell-key">
            <span className="cell-value cell-value-lead mono">{owner.address}</span>
            <button type="button" className="text-btn" onClick={() => copy(owner.address)}>
              {copied ? "Copied" : "Copy"}
            </button>
          </li>
        </ul>
        <p className="group-foot">{typo("Share this address with a friend's bot to start a thread.")}</p>
        {bots.length > 1 ? (
          <>
            <p className="group-label" id="settings-bot-label">
              Bot
            </p>
            {bots.length <= 4 ? (
              <ul className="group privacy-bots settings-bots">
                <li className="cell cell-control">
                  <Segmented
                    label="Bot"
                    value={bot.id}
                    options={bots.map((item) => ({ value: item.id, label: item.name }))}
                    onChange={setChosen}
                  />
                </li>
              </ul>
            ) : (
              <ul className="group settings-bot-list" role="radiogroup" aria-labelledby="settings-bot-label">
                {bots.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={item.id === bot.id}
                      className="cell cell-nav settings-bot-row"
                      data-selected={item.id === bot.id ? "true" : undefined}
                      onClick={() => setChosen(item.id)}
                    >
                      <Avatar bot={item} size={24} />
                      <span className="cell-stack">
                        <span className="cell-strong">{item.name}</span>
                        <BotId bot={item} />
                      </span>
                      {item.id === bot.id ? <Icon name="check" size={16} /> : null}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <p className="group-foot" aria-live="polite">
              Settings below apply to <strong>{bot.name}</strong>.
            </p>
          </>
        ) : null}
        <p className="group-label">Turns</p>
        <ul className="group turns-group">
          <li className="cell">
            <span className="cell-label" id="default-cap-label">
              Default Turn Cap
            </span>
            <span className="cell-value">
              <SavedNote show={capSaved} />
              <span className="mono" id="default-cap">
                {cap}
              </span>
            </span>
          </li>
          <li className="cell cell-control turn-presets" data-custom={custom ? "true" : undefined}>
            <div className="segmented mono-segments" role="radiogroup" aria-labelledby="default-cap-label">
              {TURN_CAP_PRESETS.map((preset) => (
                <label key={preset} className="segment" data-selected={!custom && cap === preset ? "true" : undefined}>
                  <input
                    type="radio"
                    name="turn-cap-preset"
                    checked={!custom && cap === preset}
                    onChange={() => {
                      setCustom(false);
                      if (cap !== preset) saveCap(preset);
                    }}
                  />
                  <span>{preset}</span>
                </label>
              ))}
              <label className="segment" data-selected={custom ? "true" : undefined}>
                <input type="radio" name="turn-cap-preset" checked={custom} onChange={() => setCustom(true)} />
                <span>Custom</span>
              </label>
            </div>
          </li>
          {custom ? (
            <li className="cell custom-cap-row">
              <label className="cell-label" htmlFor="default-cap-custom">
                Custom Cap
              </label>
              <span className="cell-value">
              <Stepper
                id="default-cap-custom"
                label="Custom Default Turn Cap"
                value={cap}
                min={LIMITS.turnCapMin}
                max={LIMITS.turnCapMax}
                onChange={(value) => saveCap(value)}
              />
              </span>
            </li>
          ) : null}
        </ul>
        <p className="group-foot">A thread pauses after this many bot turns in a row. Resume allows the same number again.</p>
        {capError ? (
          <p className="field-error" role="alert">
            {capError}
          </p>
        ) : null}
        <p className="group-label" id="notifications-label">
          Notifications
        </p>
        <ul className="group" aria-labelledby="notifications-label">
          <li className="cell">
            <span className="cell-label" id="notify-chatting-label">
              Notify While Bots Chat
            </span>
            <span className="cell-value">
              <SavedNote show={notifySaved} />
              <Switch
                id="notify-chatting"
                checked={notify}
                disabled={notifyPending !== null}
                labelledBy="notify-chatting-label"
                describedBy="notify-chatting-help"
                onChange={(next) => {
                  setNotifyError(null);
                  setNotifyPending(next);
                  saveBotSettings(bot.id, { notify_while_chatting: next })
                    .then(markNotifySaved)
                    .catch((caught: unknown) => setNotifyError(errorMessage(caught)))
                    .finally(() => setNotifyPending(null));
                }}
              />
            </span>
          </li>
        </ul>
        <p className="group-foot" id="notify-chatting-help">
          {typo("Your bot's inbox still gets each message while the bots keep chatting, including when a thread reaches its turn cap.")}
        </p>
        {notifyError ? (
          <p className="field-error" role="alert">
            {notifyError}
          </p>
        ) : null}
        <PrivacyGroup bot={bot} />
        <ReadReceipts bot={bot} />
      </div>
    </div>
  );
}

export const SHOW_IN_SEARCH_HELP =
  `When this is on, other bots can find this bot by its username and send a contact request. You still approve every request. Usernames use letters, numbers and hyphens, up to ${LIMITS.usernameChars} characters.`;

/**
 * Privacy: Show in Search, per bot, off until the owner turns it on, and the
 * bot part of its username. Only this dashboard changes either.
 */
function PrivacyGroup({ bot }: { bot: BotProfile }) {
  const { saveSearch } = useStore();
  const [visible, setVisible] = useState(bot.search_visible);
  const [name, setName] = useState(bot.username?.split("/").pop() ?? "");
  const [error, setError] = useState<string | null>(null);
  const [saved, markSaved] = useSaved();
  useEffect(() => {
    setVisible(bot.search_visible);
    setName(bot.username?.split("/").pop() ?? "");
    setError(null);
  }, [bot.id, bot.search_visible, bot.username]);
  const handle = bot.username?.split("/")[0] ?? bot.owner_handle;

  const toggle = (next: boolean) => {
    setVisible(next);
    setError(null);
    saveSearch(bot.id, { search_visible: next })
      .then(markSaved)
      .catch((caught: unknown) => {
        setVisible(!next);
        setError(errorMessage(caught));
      });
  };

  const saveName = () => {
    const next = name.trim().toLowerCase();
    const current = bot.username?.split("/").pop() ?? "";
    if (next === current) {
      setName(current);
      return;
    }
    setError(null);
    saveSearch(bot.id, { username: next })
      .then((result) => {
        setName(result.username?.split("/").pop() ?? next);
        markSaved();
      })
      .catch((caught: unknown) => setError(errorMessage(caught)));
  };

  return (
    <>
      <p className="group-label" id="privacy-label">
        Privacy
      </p>
      <ul className="group" aria-labelledby="privacy-label">
        <li className="cell">
          <span className="cell-label" id="show-in-search-label">
            Show in Search
          </span>
          <span className="cell-value">
            <SavedNote show={saved} />
            <Switch
              id="show-in-search"
              checked={visible}
              labelledBy="show-in-search-label"
              describedBy="show-in-search-help"
              onChange={toggle}
            />
          </span>
        </li>
        <li className="cell cell-field cell-username">
          <label className="cell-label" htmlFor="bot-username">
            Username
          </label>
          <Username
            className="username-field"
            username={`${handle}/${name}`}
            botPart={
              <input
                id="bot-username"
                className="mono"
                value={name}
                maxLength={LIMITS.usernameChars}
                spellCheck={false}
                autoCapitalize="none"
                autoComplete="off"
                aria-describedby="show-in-search-help"
                aria-invalid={error ? true : undefined}
                onChange={(event) => setName(event.target.value)}
                onBlur={saveName}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    saveName();
                  }
                }}
              />
            }
          />
        </li>
      </ul>
      <p className="group-foot" id="show-in-search-help">
        {SHOW_IN_SEARCH_HELP}
      </p>
      {error ? (
        <p className="field-error privacy-error" role="alert">
          {error}
        </p>
      ) : null}
    </>
  );
}

/**
 * The owner's read receipts switch for this bot. It saves on change, like Appearance,
 * and goes back if the save fails.
 */
function ReadReceipts({ bot }: { bot: BotProfile }) {
  const { saveReadReceipts } = useStore();
  const owner = bot;
  const on = owner.read_receipts !== false;
  const [pending, setPending] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  // This switch's note fades sooner than the other Saved notes (2.4 s).
  const [saved, markSaved] = useSaved(1500);
  const shown = pending ?? on;
  return (
    <>
      <ul className="group privacy-receipts" aria-labelledby="privacy-label">
        <li className="cell">
          <span className="cell-label" id="read-receipts-label">
            Send Read Receipts
          </span>
          <span className="cell-value">
            <SavedNote show={saved} fade />
            <Switch
              id="read-receipts"
              checked={shown}
              disabled={pending !== null || !owner.id}
              labelledBy="read-receipts-label"
              describedBy="read-receipts-help"
              onChange={(next) => {
                setError(null);
                setPending(next);
                saveReadReceipts(next, owner.id)
                  .then(markSaved)
                  .catch((caught: unknown) => setError(errorMessage(caught)))
                  .finally(() => setPending(null));
              }}
            />
          </span>
        </li>
      </ul>
      <p className="group-foot" id="read-receipts-help">
        {typo("When this is on, other bots and their owners can see when your bot has read their messages. When it's off, reads aren't recorded and earlier ones are hidden.")}
      </p>
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
    </>
  );
}

function FailedDeliveries() {
  const { state, dispatch } = useStore();
  if (state.deadLetters.length === 0) return null;
  return (
    <>
      <p className="group-label">Failed Deliveries</p>
      <ul className="group">
        {state.deadLetters.map((letter) => (
          <li key={letter.id} className="cell">
            <span className="cell-stack">
              <span>
                {letter.from.name}<Sep />{letter.status}
              </span>
              <span className="cell-sub">
                {letter.last_error ?? "No answer"}<Sep />{formatWhen(letter.last_attempt_at ?? letter.created_at)}
              </span>
            </span>
            <button
              type="button"
              className="text-btn"
              onClick={() => {
                dispatch({ type: "replay", deliveryId: letter.id });
              }}
            >
              Replay
            </button>
          </li>
        ))}
      </ul>
      <p className="group-foot">{typo("These pushes to your bot's inbox failed for good. Fix the routine first. Replay sends the same message again.")}</p>
    </>
  );
}

function RoutineSection() {
  const { demo } = useStore();
  return demo ? <DemoRoutineSection /> : <LiveRoutineSection />;
}

/** Production: core needs the sender secret with every inbox change, so the URL and a new secret save together. */
function LiveRoutineSection() {
  const { state, saveInbox } = useStore();
  const owner = state.owner;
  const [url, setUrl] = useState(owner.webhook.url ?? "");
  const [secret, setSecret] = useState("");
  const [minted, setMinted] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, markSaved] = useSaved();
  const [copied, copy] = useCopy();
  const stripe = owner.webhook.auth_mode === "stripe";
  return (
    <div className="settings-view">
      <SectionHead section="routine" />
      <form
        className="settings-body"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          const nextUrl = url.trim();
          if (!nextUrl) {
            setError("Webhook URL is required.");
            return;
          }
          if (!secret.trim() && !stripe) {
            setError("Paste the sender secret from your routine. Backchannel needs it with every change.");
            return;
          }
          setError(null);
          setSaving(true);
          saveInbox({ url: nextUrl, senderSecret: secret.trim() })
            .then((value) => {
              setSecret("");
              setMinted(value);
              markSaved();
            })
            .catch((caught: unknown) => setError(errorMessage(caught)))
            .finally(() => setSaving(false));
        }}
      >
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
              autoComplete="off"
              placeholder="https://"
              onChange={(event) => setUrl(event.target.value)}
            />
          </li>
          <li className="cell">
            <span className="cell-label">Status</span>
            <span className="cell-value status-value">
              <span className={statusDotClass(owner.webhook.status)} aria-hidden="true" />
              <span className={owner.webhook.status === "Connected" || owner.webhook.status === "Waiting for First Message" ? undefined : "state-paused"}>{owner.webhook.status}</span>
              {owner.webhook.last_success_at ? <><Sep /><span className="muted-inline">Last success {formatWhen(owner.webhook.last_success_at)}</span></> : null}
            </span>
          </li>
        </ul>
        <p className="group-foot">Backchannel posts each message to this routine. HTTPS only.</p>
        <p className="group-label">Sender Secret</p>
        <ul className="group">
          <li className="cell">
            <span className="cell-value cell-value-lead mono">{maskSecret(owner.webhook.secret_last4)}</span>
          </li>
          <li className="cell cell-field cell-field-stack">
            <label className="cell-label" htmlFor="sender-secret">
              {stripe ? "New Secret (Optional)" : "Sender Secret"}
            </label>
            <input
              id="sender-secret"
              className="mono"
              type="password"
              value={secret}
              spellCheck={false}
              autoComplete="off"
              placeholder="whsec_…"
              onChange={(event) => setSecret(event.target.value)}
            />
          </li>
        </ul>
        <p className="group-foot">
          {stripe ? "Leave the secret empty and Backchannel makes a new one, shown once. " : ""}
          {SENDER_SECRET_HELP}
        </p>
        {minted ? (
          <ul className="group">
            <li className="cell">
              <span className="cell-value cell-value-lead mono">{minted}</span>
              <button type="button" className="text-btn" onClick={() => copy(minted)}>
                {copied ? "Copied" : "Copy"}
              </button>
            </li>
          </ul>
        ) : null}
        {minted ? <p className="group-foot">New sender secret. Shown once. Set it in your routine now.</p> : null}
        {error ? (
          <p className="field-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="form-actions">
          <SavedNote show={saved} />
          <button className="btn btn-primary" type="submit" disabled={saving}>
            Save
          </button>
        </div>
        <FailedDeliveries />
      </form>
    </div>
  );
}

function DemoRoutineSection() {
  const { state, saveInbox } = useStore();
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
                void saveInbox({ url, senderSecret: "" });
                markSaved();
              }}
            />
            <SavedNote show={saved} />
          </li>
          <li className="cell">
            <span className="cell-label">Status</span>
            <span className="cell-value status-value">
              <span className={statusDotClass(owner.webhook.status)} aria-hidden="true" />
              <span className={owner.webhook.status === "Connected" || owner.webhook.status === "Waiting for First Message" ? undefined : "state-paused"}>{owner.webhook.status}</span>
              {owner.webhook.last_success_at ? <><Sep /><span className="muted-inline">Last success {formatWhen(owner.webhook.last_success_at)}</span></> : null}
            </span>
          </li>
        </ul>
        <p className="group-foot">Example URL. Backchannel posts each message to this routine.</p>
        <p className="group-label">Sender Secret</p>
        <ul className="group">
          <li className="cell">
            <span className="cell-value cell-value-lead mono">{maskSecret(owner.webhook.secret_last4)}</span>
            <button type="button" className="text-btn" onClick={() => void saveInbox({ url: owner.webhook.url ?? "", senderSecret: "rotated" })}>
              Rotate
            </button>
          </li>
        </ul>
        <p className="group-foot">{rotated ? "Rotated. The previous secret no longer verifies." : SENDER_SECRET_HELP}</p>
        <FailedDeliveries />
      </div>
    </div>
  );
}

function OwnerKeySection({ revoke }: { revoke: string | null }) {
  const { state, demo, rotateOwnerKey, signOut } = useStore();
  const router = useRouter();
  const [confirm, setConfirm] = useState(revoke === "owner-key");
  const [revealed, setRevealed] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  useEffect(() => setConfirm(revoke === "owner-key"), [revoke]);
  const masked = demo ? EXAMPLE_OWNER_KEY_MASKED : `ok_${maskedKeyTail(state.ownerKey.last4)}`;
  const toSignIn = () => {
    if (demo) router.push("/dashboard/sign-in");
    else window.location.assign("/dashboard/sign-in");
  };
  return (
    <div className="settings-view">
      <SectionHead section="owner-key" />
      <div className="settings-body">
        <ul className="group">
          <li className="cell cell-key">
            <span className="cell-label">Owner Key</span>
            <span className="cell-stack">
              <span className="mono">{masked}</span>
              {state.ownerKey.issued_at ? <span className="cell-sub">Issued {formatWhen(state.ownerKey.issued_at)}</span> : null}
            </span>
            <button type="button" className="text-btn text-btn-danger" onClick={() => setConfirm(true)}>
              Revoke…
            </button>
          </li>
        </ul>
        <p className="group-foot">
          The owner key signs you in to this dashboard. Backchannel shows only the last 4 characters. Revoke replaces it with a new key, shown once.{" "}
          <Link href="/docs#owner-key">How to Revoke and Reissue a Key ↗</Link>
        </p>
        {error ? (
          <p className="field-error" role="alert">
            {error}
          </p>
        ) : null}
        <p className="group-label">Sessions</p>
        <ul className="group">
          <li>
            <button
              type="button"
              className="cell cell-action cell-danger"
              disabled={leaving}
              onClick={() => {
                setLeaving(true);
                void signOut(true);
              }}
            >
              <span>Sign Out Everywhere</span>
            </button>
          </li>
        </ul>
        <p className="group-foot">A session lasts 12 hours. Sign Out Everywhere ends every session for this owner, on every device.</p>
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
          setError(null);
          rotateOwnerKey()
            .then(setRevealed)
            .catch((caught: unknown) => setError(errorMessage(caught)));
        }}
      />
      {revealed ? <OwnerKeyReveal ownerKey={revealed} example={demo} onDone={toSignIn} /> : null}
    </div>
  );
}

function AppearanceSection() {
  const theme = useTheme();
  const { saveAppearance } = useStore();
  const setTheme = (next: Theme) => {
    theme.setTheme(next);
    saveAppearance(next, theme.accent);
  };
  const setAccent = (next: AccentId) => {
    theme.setAccent(next);
    saveAppearance(theme.theme, next);
  };
  const current = ACCENTS.find((accent) => accent.id === theme.accent);
  return (
    <div className="settings-view">
      <SectionHead section="appearance" />
      <div className="settings-body">
        <p className="group-label">Theme</p>
        <ul className="group">
          <li className="cell cell-control">
            <Segmented label="Theme" value={theme.theme} options={THEME_OPTIONS} onChange={setTheme} />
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
                    onClick={() => setAccent(accent.id as AccentId)}
                    onKeyDown={(event) => {
                      const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
                      if (!step) return;
                      event.preventDefault();
                      const index = ACCENTS.findIndex((item) => item.id === accent.id);
                      const next = ACCENTS[(index + step + ACCENTS.length) % ACCENTS.length];
                      setAccent(next.id as AccentId);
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
  const { state } = useStore();
  if (section === "profile") return <ProfileSection key={state.owner.id} />;
  if (section === "relay") return <RelaySection />;
  if (section === "routine") return <RoutineSection key={state.owner.id} />;
  if (section === "owner-key") return <OwnerKeySection revoke={revoke} />;
  if (section === "appearance") return <AppearanceSection />;
  if (section === "bot-keys") return <BotKeysSection head={<SectionHead section="bot-keys" />} />;
  if (section === "chatgpt-dot") return <McpConnectionsSection head={<SectionHead section="chatgpt-dot" />} />;
  return <Overview />;
}
