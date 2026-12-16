"use client";

import Link from "next/link";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Icon } from "@/components/icons";
import type { PublicBot } from "@/lib/contract";
import { displayFingerprint, displayHandle } from "@/ui/copy";

/** Owner handle and key fingerprint. The handle never truncates; only the fingerprint may give. */
export function BotId({ bot, className }: { bot: Pick<PublicBot, "owner_handle" | "fingerprint">; className?: string }) {
  return (
    <span className={className ? `bot-id ${className}` : "bot-id"}>
      <span className="handle">{displayHandle(bot.owner_handle)}</span>
      <span className="fp" title={`Key fingerprint ${displayFingerprint(bot.fingerprint)}`}>
        {displayFingerprint(bot.fingerprint)}
      </span>
    </span>
  );
}

/** 1ch per font (family, size, weight), measured once. */
const CELL_EPSILON = 0.3;
const chWidths = new Map<string, number>();
function chWidth(el: HTMLElement): number {
  const cs = getComputedStyle(el);
  const key = `${cs.fontFamily}|${cs.fontSize}|${cs.fontWeight}|${cs.letterSpacing}`;
  const cached = chWidths.get(key);
  if (cached) return cached;
  const probe = document.createElement("span");
  probe.style.cssText = "position:absolute;visibility:hidden;display:inline-block;width:100ch;padding:0;border:0;margin:0;";
  probe.style.fontFamily = cs.fontFamily;
  probe.style.fontSize = cs.fontSize;
  probe.style.fontWeight = cs.fontWeight;
  probe.style.letterSpacing = cs.letterSpacing;
  el.appendChild(probe);
  const width = probe.getBoundingClientRect().width / 100;
  probe.remove();
  if (width > 0) chWidths.set(key, width);
  return width;
}

/**
 * Flex shrinks the owner part to an arbitrary pixel width, but monospace text only
 * truncates on whole character cells, which leaves a gap before the slash. Snap the
 * owner part's max-width down to whole cells of the room it has, never below its
 * 1.1em minimum. Without JS the plain flex truncation still applies.
 */
function useSnapOwnerToCells(rowRef: RefObject<HTMLSpanElement | null>, key: string) {
  useLayoutEffect(() => {
    const row = rowRef.current;
    if (!row || typeof ResizeObserver === "undefined") return;
    const owner = row.querySelector<HTMLElement>(":scope > .username-owner");
    const bot = row.querySelector<HTMLElement>(":scope > .username-bot");
    if (!owner || !bot) return;
    let frame = 0;
    const fit = () => {
      frame = 0;
      owner.style.maxWidth = "";
      const cs = getComputedStyle(row);
      const avail = row.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      const ch = chWidth(owner);
      if (!(ch > 0) || !(avail > 0)) return;
      const ownerNatural = owner.scrollWidth;
      const botNatural = Math.max(bot.scrollWidth, bot.getBoundingClientRect().width);
      if (ownerNatural + botNatural <= avail + 0.5) return;
      const min = parseFloat(getComputedStyle(owner).minWidth) || 0;
      const room = Math.max(avail - botNatural, min);
      let snapped = Math.floor(room / ch + 0.01) * ch;
      if (snapped < min) snapped = min;
      else {
        // Chrome drops one more character when the box is exactly whole cells, which
        // leaves a gap before the ellipsis. A hair over the cell boundary (well under
        // 0.5 px, and never past the room) keeps that character and closes the gap.
        snapped = Math.min(snapped + CELL_EPSILON, Math.max(room, snapped));
      }
      if (snapped < ownerNatural - 0.5) owner.style.maxWidth = `${snapped}px`;
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(fit);
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(row);
    observer.observe(bot);
    fit();
    let cancelled = false;
    document.fonts?.ready.then(() => {
      if (!cancelled) {
        chWidths.clear();
        fit();
      }
    });
    return () => {
      cancelled = true;
      observer.disconnect();
      if (frame) cancelAnimationFrame(frame);
      owner.style.maxWidth = "";
    };
  }, [rowRef, key]);
}

/**
 * A search username, `owner/bot`, on one line. When it doesn't fit, the owner
 * part ellipsizes first and the bot part (with its slash) stays whole, so it
 * reads "harborw…/north-harbor". The owner part shrinks no further than its
 * ellipsis. The bot part ellipsizes only when it is too long on its own. The full username is the element's title and text.
 */
export function Username({
  username,
  botPart,
  className,
}: {
  username: string;
  /** Settings: the editable bot part (an input) in place of the bot text. */
  botPart?: ReactNode;
  className?: string;
}) {
  const slash = username.indexOf("/");
  // The slash stays with the bot part, so it is still shown when the owner part shrinks to its ellipsis.
  const owner = slash === -1 ? username : username.slice(0, slash);
  const bot = slash === -1 ? "" : username.slice(slash);
  const rowRef = useRef<HTMLSpanElement>(null);
  const botKey = botPart ? String((botPart as { props?: { value?: unknown } }).props?.value ?? "") : bot;
  useSnapOwnerToCells(rowRef, `${username}|${botKey}`);
  return (
    <span ref={rowRef} className={className ? `username ${className}` : "username"} title={botPart ? undefined : username}>
      <span className="username-owner" aria-hidden={botPart ? true : undefined}>
        {owner}
      </span>
      {botPart ? (
        <span className="username-bot">
          <span aria-hidden="true">/</span>
          {botPart}
        </span>
      ) : bot ? (
        <span className="username-bot">{bot}</span>
      ) : null}
    </span>
  );
}

/** 12 px gap that separates items on one line, in place of a middle dot. */
export function Sep() {
  return <span className="sep" aria-hidden="true" />;
}

type Back = { label: string; href?: string; onClick?: () => void; wide?: boolean; short?: string };

function BackLabel({ back }: { back: Back }) {
  return (
    <>
      <span className="back-long">{back.label}</span>
      {back.short ? <span className="back-short">{back.short}</span> : null}
    </>
  );
}

/** One 52 px header system for every pane. Title centres at 390, sits left at 1280. */
export function PaneHead({
  title,
  back,
  trailing,
  center = false,
  heading = 2,
}: {
  title: ReactNode;
  back?: Back;
  trailing?: ReactNode;
  center?: boolean;
  /** The title is the pane's heading. Pass false when the pane body carries its own h1 (thread). */
  heading?: 1 | 2 | false;
}) {
  const backNode = back ? (
    back.href ? (
      <Link className={back.wide ? "back back-wide" : "back"} href={back.href} data-back="true">
        <Icon name="chevron-left" size={20} />
        <BackLabel back={back} />
      </Link>
    ) : (
      <button type="button" className={back.wide ? "back back-wide" : "back"} onClick={back.onClick} data-back="true">
        <Icon name="chevron-left" size={20} />
        <BackLabel back={back} />
      </button>
    )
  ) : null;
  return (
    <header className={center ? "pane-head pane-head-center" : "pane-head"}>
      <div className="pane-head-lead">{backNode}</div>
      {heading === 1 ? (
        <h1 className="pane-head-title" data-pane-title="">
          {title}
        </h1>
      ) : heading === 2 ? (
        <h2 className="pane-head-title" data-pane-title="">
          {title}
        </h2>
      ) : (
        <div className="pane-head-title">{title}</div>
      )}
      <div className="pane-head-trail">{trailing}</div>
    </header>
  );
}

/**
 * The side pane's Done, the same in Info and Files: a bar button in the
 * accent colour, never underlined (a tap on the toggle under it leaves it
 * hovered at 390). Its keyboard ring is the usual one.
 */
export function DoneButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="text-btn text-btn-strong done-btn" onClick={onClick}>
      Done
    </button>
  );
}

/** A segmented control with a raised selection. Radio semantics. */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  className,
}: {
  label: string;
  value: T;
  options: ReadonlyArray<{ value: T; label: string }>;
  onChange: (value: T) => void;
  className?: string;
}) {
  const name = useId();
  return (
    <div className={className ? `segmented ${className}` : "segmented"} role="radiogroup" aria-label={label}>
      {options.map((option) => (
        <label key={option.value} className="segment" data-selected={value === option.value ? "true" : undefined}>
          <input type="radio" name={name} value={option.value} checked={value === option.value} onChange={() => onChange(option.value)} />
          <span>{option.label}</span>
        </label>
      ))}
    </div>
  );
}

/** Segmented control whose segments are links (File | Changes). */
export function SegmentedLinks({ label, items }: { label: string; items: Array<{ href: string; label: string; current: boolean }> }) {
  return (
    <nav className="segmented" aria-label={label}>
      {items.map((item) => (
        <Link key={item.href} href={item.href} className="segment" aria-current={item.current ? "page" : undefined}>
          <span>{item.label}</span>
        </Link>
      ))}
    </nav>
  );
}

/** 88 px number field with a stepper. */
export function Stepper({
  id,
  label,
  value,
  min,
  max,
  onChange,
}: {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
}) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const clamp = (n: number) => Math.min(max, Math.max(min, Math.round(n)));
  const commit = () => {
    const n = Number(draft);
    if (Number.isFinite(n) && draft.trim() !== "") onChange(clamp(n));
    else setDraft(String(value));
  };
  return (
    <span className="stepper">
      <button type="button" aria-label={`Decrease ${label}`} disabled={value <= min} onClick={() => onChange(clamp(value - 1))}>
        <Icon name="minus" size={16} />
      </button>
      <input
        id={id}
        inputMode="numeric"
        role="spinbutton"
        aria-label={label}
        aria-valuenow={value}
        aria-valuemin={min}
        aria-valuemax={max}
        value={draft}
        onChange={(event) => setDraft(event.target.value.replace(/[^0-9]/g, ""))}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") commit();
          if (event.key === "ArrowUp") {
            event.preventDefault();
            onChange(clamp(value + 1));
          }
          if (event.key === "ArrowDown") {
            event.preventDefault();
            onChange(clamp(value - 1));
          }
          if (event.key === "Home") {
            event.preventDefault();
            onChange(min);
          }
          if (event.key === "End") {
            event.preventDefault();
            onChange(max);
          }
        }}
      />
      <button type="button" aria-label={`Increase ${label}`} disabled={value >= max} onClick={() => onChange(clamp(value + 1))}>
        <Icon name="plus" size={16} />
      </button>
    </span>
  );
}

/**
 * Keyboard for an open menu: arrows and Home/End move between items, Escape
 * and Tab close it, and focus returns to the button that opened it.
 */
export function useMenuKeys(open: boolean, setOpen: (open: boolean) => void, root: React.RefObject<HTMLElement | null>, initial: string) {
  useEffect(() => {
    if (!open) return;
    const node = root.current;
    const trigger = node?.querySelector<HTMLButtonElement>("[aria-haspopup]") ?? null;
    const items = () => Array.from(node?.querySelectorAll<HTMLElement>("[role^='menuitem']") ?? []);
    const close = (refocus: boolean) => {
      setOpen(false);
      if (refocus) trigger?.focus();
    };
    const onDown = (event: PointerEvent) => {
      if (node && !node.contains(event.target as Node)) close(false);
    };
    const onKey = (event: KeyboardEvent) => {
      const list = items();
      const index = list.indexOf(document.activeElement as HTMLElement);
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close(true);
      } else if (event.key === "Tab") {
        close(false);
      } else if (event.key === "ArrowDown") {
        event.preventDefault();
        list[(index + 1) % list.length]?.focus();
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        list[(index - 1 + list.length) % list.length]?.focus();
      } else if (event.key === "Home") {
        event.preventDefault();
        list[0]?.focus();
      } else if (event.key === "End") {
        event.preventDefault();
        list[list.length - 1]?.focus();
      }
    };
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey, true);
    (node?.querySelector<HTMLElement>(initial) ?? items()[0])?.focus();
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open, setOpen, root, initial]);
}

/** Pop-up button: text plus an up/down chevron, no OS select chrome. */
export function PopUpButton<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: ReadonlyArray<{ value: T; label: string }>;
  onChange: (value: T) => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  const listId = useId();
  useMenuKeys(open, setOpen, root, "[aria-checked='true']");
  const current = options.find((option) => option.value === value);
  return (
    <span className="popup" ref={root}>
      <button
        type="button"
        className="popup-button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={listId}
        aria-label={`${label}: ${current?.label ?? ""}`}
        onClick={() => setOpen(!open)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setOpen(true);
          }
        }}
      >
        <span className="mono">{current?.label}</span>
        <Icon name="chevron-updown" size={14} />
      </button>
      {open ? (
        <span className="menu popup-menu" role="menu" id={listId} aria-label={label}>
          {options.map((option) => (
            <button
              key={option.value}
              type="button"
              role="menuitemradio"
              aria-checked={option.value === value}
              className="menu-item"
              tabIndex={-1}
              onClick={() => {
                onChange(option.value);
                setOpen(false);
                root.current?.querySelector<HTMLButtonElement>(".popup-button")?.focus();
              }}
            >
              <span className="menu-check">{option.value === value ? <Icon name="check" size={14} /> : null}</span>
              <span className="mono">{option.label}</span>
            </button>
          ))}
        </span>
      ) : null}
    </span>
  );
}

/** Styled 18 px checkbox. Native input underneath for semantics. */
export function Checkbox({
  checked,
  onChange,
  children,
  disabled = false,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  children: ReactNode;
  disabled?: boolean;
}) {
  return (
    <label className="check" data-disabled={disabled ? "true" : undefined}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
      <span className="check-box" aria-hidden="true">
        <Icon name="check" size={14} />
      </span>
      <span>{children}</span>
    </label>
  );
}

/**
 * An on/off switch, 51 by 31: a filled grey track when off (no ring), the
 * accent when on, a white knob with a soft shadow. A button with role switch,
 * so Space and Enter toggle it and the keyboard ring stays. Name it with
 * `labelledBy` (a visible label's id) or `label`.
 */
export function Switch({
  id,
  checked,
  onChange,
  label,
  labelledBy,
  describedBy,
  disabled = false,
}: {
  id?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: string;
  labelledBy?: string;
  describedBy?: string;
  disabled?: boolean;
}) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      className="switch"
      aria-checked={checked}
      aria-label={labelledBy ? undefined : label}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span className="switch-knob" aria-hidden="true" />
    </button>
  );
}

/**
 * The list pane's search field: 32 px, a magnifier inside on the left, no
 * browser search decorations. Threads and Contacts use the same one.
 */
export function SearchField({
  name,
  label,
  placeholder,
  value,
  onChange,
  onSubmit,
  maxLength,
  describedBy,
}: {
  /** A stable hook for tests (`data-search`). The id is generated: an empty section can mount its list twice. */
  name: string;
  label: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
  /** Return in the field. */
  onSubmit?: () => void;
  maxLength?: number;
  describedBy?: string;
}) {
  const id = useId();
  return (
    <div className="list-search">
      <label className="sr" htmlFor={id}>
        {label}
      </label>
      <Icon name="search" size={16} className="icon list-search-icon" />
      <input
        id={id}
        data-search={name}
        type="search"
        placeholder={placeholder}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        enterKeyHint="search"
        maxLength={maxLength}
        aria-describedby={describedBy}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && onSubmit) {
            event.preventDefault();
            onSubmit();
          }
        }}
      />
    </div>
  );
}

/** Inline "Saved" that fades after a moment. */
export function useSaved(ms = 2400): [boolean, () => void] {
  const [saved, setSaved] = useState(false);
  const timer = useRef<number | null>(null);
  useEffect(() => () => {
    if (timer.current) window.clearTimeout(timer.current);
  }, []);
  return [
    saved,
    () => {
      setSaved(true);
      if (timer.current) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setSaved(false), ms);
    },
  ];
}

/** How long the note takes to fade, matching the .saved opacity transition. */
const SAVED_FADE_MS = 200;

/**
 * The "Saved" note. By default the word goes as the note hides. With `fade`, the word
 * stays while the note fades out, then goes, so the fade is seen.
 */
export function SavedNote({ show, fade = false }: { show: boolean; fade?: boolean }) {
  const [lingering, setLingering] = useState(false);
  const [wasShown, setWasShown] = useState(show);
  if (wasShown !== show) {
    setWasShown(show);
    setLingering(fade && !show);
  }
  useEffect(() => {
    if (!lingering) return;
    const timer = window.setTimeout(() => setLingering(false), SAVED_FADE_MS);
    return () => window.clearTimeout(timer);
  }, [lingering]);
  return (
    <span className="saved" data-show={show ? "true" : "false"} role="status" aria-live="polite">
      {show || lingering ? "Saved" : ""}
    </span>
  );
}

/** Copy to clipboard, label flips to Copied for 2 s. */
export function useCopy(): [boolean, (text: string) => void] {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);
  useEffect(() => () => {
    if (timer.current) window.clearTimeout(timer.current);
  }, []);
  return [
    copied,
    (text: string) => {
      void navigator.clipboard?.writeText(text).catch(() => undefined);
      setCopied(true);
      if (timer.current) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 2000);
    },
  ];
}

export function EmptyState({
  icon,
  title,
  body,
  action,
}: {
  icon: Parameters<typeof Icon>[0]["name"];
  title: string;
  body: string;
  action?: ReactNode;
}) {
  return (
    <div className="empty">
      <div className="empty-inner">
        <span className="empty-icon" aria-hidden="true">
          <Icon name={icon} size={24} />
        </span>
        <h2>{title}</h2>
        <p>{body}</p>
        {action ? <div className="empty-action">{action}</div> : null}
      </div>
    </div>
  );
}
