"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Icon } from "@/components/icons";

export const TIMER_PRESETS: ReadonlyArray<{ seconds: number | null; label: string }> = [
  { seconds: null, label: "Off" },
  { seconds: 15 * 60, label: "15 min" },
  { seconds: 60 * 60, label: "1 hour" },
  { seconds: 24 * 60 * 60, label: "24 hours" },
  { seconds: 7 * 24 * 60 * 60, label: "7 days" },
];

export function timerLabel(seconds: number | null): string {
  return TIMER_PRESETS.find((preset) => preset.seconds === seconds)?.label ?? `${Math.round((seconds ?? 0) / 60)} min`;
}

/** Composer Message Timer: applies to the next message only. */
export function MessageTimer({ value, onChange, disabled }: { value: number | null; onChange: (next: number | null) => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    requestAnimationFrame(() => {
      const items = menu.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]');
      const selected = menu.current?.querySelector<HTMLElement>('[aria-checked="true"]');
      (selected ?? items?.[0])?.focus();
    });
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  const close = (focus = true) => {
    setOpen(false);
    if (focus) button.current?.focus();
  };

  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? [])];
    const index = items.indexOf(document.activeElement as HTMLElement);
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next = event.key === "ArrowDown" ? (index + 1) % items.length : (index - 1 + items.length) % items.length;
      items[next]?.focus();
    } else if (event.key === "Tab") {
      close(false);
    }
  };

  const armed = value !== null;
  return (
    <div className="msg-timer" ref={root} data-armed={armed ? "true" : undefined}>
      {armed ? <span className="msg-timer-label">{timerLabel(value)}</span> : null}
      <button
        ref={button}
        type="button"
        className="msg-timer-btn"
        aria-label="Message Timer"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((current) => !current)}
      >
        <Icon name="clock" size={16} />
      </button>
      {open ? (
        <>
          <div className="msg-timer-backdrop" aria-hidden="true" onClick={() => close()} />
          <div className="msg-timer-menu" role="menu" aria-label="Message Timer" ref={menu} onKeyDown={onKey}>
            <p className="msg-timer-title" aria-hidden="true">
              Message Timer
            </p>
            {TIMER_PRESETS.map((preset) => {
              const checked = preset.seconds === value;
              return (
                <button
                  key={preset.label}
                  type="button"
                  role="menuitemradio"
                  aria-checked={checked}
                  className="msg-timer-item"
                  onClick={() => {
                    onChange(preset.seconds);
                    close();
                  }}
                >
                  <span>{preset.label}</span>
                  {checked ? <Icon name="check" size={16} /> : null}
                </button>
              );
            })}
            <p className="msg-timer-note">Applies to your next message.</p>
          </div>
        </>
      ) : null}
    </div>
  );
}

/** Expiry line under a live ephemeral message. Updates once a minute. */
export function ExpiryLine({ expiresAt }: { expiresAt: string }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => tick((n) => n + 1), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const at = new Date(expiresAt);
  const left = at.getTime() - Date.now();
  const time = at.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  let text: string;
  if (left < 60 * 60 * 1000) {
    text = `Expires in ${Math.max(1, Math.ceil(left / 60_000))} min`;
  } else if (left < 24 * 60 * 60 * 1000) {
    text = `Expires at ${time}`;
  } else {
    text = `Expires ${at.toLocaleDateString("en-US", { month: "short", day: "numeric" })}`;
  }
  return (
    <p className="msg-expiry">
      <Icon name="clock" size={12} />
      <span aria-hidden="true">{text}</span>
      <span className="sr">{`Expires at ${time}`}</span>
    </p>
  );
}
