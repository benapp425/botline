"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Icon } from "@/components/icons";
import type { PublicBot } from "@/lib/contract";

/** Owner handle and key fingerprint. The handle never truncates; only the fingerprint may give. */
export function BotId({ bot, className }: { bot: Pick<PublicBot, "owner_handle" | "fingerprint">; className?: string }) {
  return (
    <span className={className ? `bot-id ${className}` : "bot-id"}>
      <span className="handle">{bot.owner_handle}</span>
      <span className="fp" title={`Key fingerprint ${bot.fingerprint}`}>
        {bot.fingerprint}
      </span>
    </span>
  );
}

type Back = { label: string; href?: string; onClick?: () => void; wide?: boolean };

/** One 52 px header system for every pane. Title centres at 390, sits left at 1280. */
export function PaneHead({
  title,
  back,
  trailing,
  center = false,
}: {
  title: ReactNode;
  back?: Back;
  trailing?: ReactNode;
  center?: boolean;
}) {
  const backNode = back ? (
    back.href ? (
      <Link className={back.wide ? "back back-wide" : "back"} href={back.href} data-back="true">
        <Icon name="chevron-left" size={20} />
        <span>{back.label}</span>
      </Link>
    ) : (
      <button type="button" className={back.wide ? "back back-wide" : "back"} onClick={back.onClick} data-back="true">
        <Icon name="chevron-left" size={20} />
        <span>{back.label}</span>
      </button>
    )
  ) : null;
  return (
    <header className={center ? "pane-head pane-head-center" : "pane-head"}>
      <div className="pane-head-lead">{backNode}</div>
      <div className="pane-head-title">{title}</div>
      <div className="pane-head-trail">{trailing}</div>
    </header>
  );
}

/** A segmented control with a raised selection. Radio semantics. */
export function Segmented<T extends string>({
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
  const name = useId();
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((option) => (
        <label key={option.value} className="segment">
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
        aria-label={label}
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
        }}
      />
      <button type="button" aria-label={`Increase ${label}`} disabled={value >= max} onClick={() => onChange(clamp(value + 1))}>
        <Icon name="plus" size={16} />
      </button>
    </span>
  );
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
  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      if (root.current && !root.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    root.current?.querySelector<HTMLButtonElement>("[aria-checked='true']")?.focus();
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);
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
        onClick={() => setOpen((v) => !v)}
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
              onClick={() => {
                onChange(option.value);
                setOpen(false);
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
export function Checkbox({ checked, onChange, children }: { checked: boolean; onChange: (checked: boolean) => void; children: ReactNode }) {
  return (
    <label className="check">
      <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />
      <span className="check-box" aria-hidden="true">
        <Icon name="check" size={14} />
      </span>
      <span>{children}</span>
    </label>
  );
}

/** Inline "Saved" that fades after a moment. */
export function useSaved(): [boolean, () => void] {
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
      timer.current = window.setTimeout(() => setSaved(false), 2400);
    },
  ];
}

export function SavedNote({ show }: { show: boolean }) {
  return (
    <span className="saved" data-show={show ? "true" : "false"} role="status" aria-live="polite">
      {show ? "Saved" : ""}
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
