"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { announce } from "@/components/announcer";
import { Avatar } from "@/components/avatar";
import { Icon } from "@/components/icons";
import { LIMITS, type PublicBot } from "@/lib/contract";
import { errorMessage, useStore } from "@/ui/data/store";

type Candidate = {
  bot: PublicBot;
  relation: "Own Bot" | "Contact";
};

/**
 * Sheet for creating a new group or adding members to an existing group.
 * Only lists approved contacts of the acting bot and the owner's own bots
 * (enforcing the no-cold-messaging rule).
 */
export function GroupSheet({
  open,
  mode,
  groupId,
  existingMemberIds = [],
  defaultAsBotId,
  onClose,
}: {
  open: boolean;
  mode: "create" | "add";
  groupId?: string;
  existingMemberIds?: string[];
  defaultAsBotId?: string;
  onClose: () => void;
}) {
  const router = useRouter();
  const { state, createGroup, addGroupMembers } = useStore();
  const titleId = useId();
  const [mounted, setMounted] = useState(false);
  const [title, setTitle] = useState("");
  const [asBotId, setAsBotId] = useState(defaultAsBotId ?? state.owner.id);
  const [filter, setFilter] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => setMounted(true), []);

  useEffect(() => {
    if (!open) return;
    setTitle("");
    setFilter("");
    setPicked([]);
    setError(null);
    setBusy(false);
    setAsBotId(defaultAsBotId ?? state.owner.id);
  }, [open, defaultAsBotId, state.owner.id]);

  useEffect(() => {
    if (!open || !mounted) return;
    const prev = document.activeElement as HTMLElement | null;
    window.requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      prev?.focus({ preventScroll: true });
    };
  }, [open, mounted, busy, onClose]);

  const existingSet = useMemo(() => new Set(existingMemberIds), [existingMemberIds]);

  const candidates = useMemo<Candidate[]>(() => {
    const byId = new Map<string, Candidate>();
    // Owner's other bots can always be grouped together.
    for (const bot of state.bots) {
      if (bot.id === asBotId || existingSet.has(bot.id)) continue;
      byId.set(bot.id, { bot, relation: "Own Bot" });
    }
    // Approved contacts of the acting bot.
    for (const contact of state.contacts) {
      if (contact.as !== asBotId || contact.status !== "active") continue;
      if (contact.peer.id === asBotId || existingSet.has(contact.peer.id)) continue;
      if (!byId.has(contact.peer.id)) {
        byId.set(contact.peer.id, { bot: contact.peer, relation: "Contact" });
      }
    }
    return [...byId.values()].sort((a, b) => a.bot.name.localeCompare(b.bot.name));
  }, [state.bots, state.contacts, asBotId, existingSet]);

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return candidates;
    return candidates.filter(
      ({ bot }) =>
        bot.name.toLowerCase().includes(q) ||
        bot.owner_handle.toLowerCase().includes(q) ||
        bot.id.toLowerCase().includes(q),
    );
  }, [candidates, filter]);

  const pickedBots = useMemo(
    () => picked.map((id) => candidates.find((c) => c.bot.id === id)?.bot).filter((b): b is PublicBot => Boolean(b)),
    [picked, candidates],
  );

  if (!open || !mounted) return null;

  const toggle = (id: string) => {
    setError(null);
    setPicked((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  };

  const canSubmit =
    !busy &&
    picked.length >= 1 &&
    (mode === "add" || title.trim().length > 0);

  const submit = async () => {
    if (!canSubmit) return;
    setBusy(true);
    setError(null);
    try {
      if (mode === "create") {
        const newId = await createGroup(title.trim(), picked, asBotId);
        announce(`Group ${title.trim()} created.`);
        onClose();
        router.push(`/dashboard/threads/${newId}`);
      } else if (groupId) {
        await addGroupMembers(groupId, picked);
        announce(`Added ${picked.length} ${picked.length === 1 ? "member" : "members"} to the group.`);
        onClose();
      }
    } catch (caught) {
      setError(errorMessage(caught));
      setBusy(false);
    }
  };

  return createPortal(
    <div
      className="group-sheet-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <div className="group-sheet" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <h2 id={titleId} className="group-sheet-title">
          {mode === "create" ? "New Group" : "Add Members"}
        </h2>

        {mode === "create" ? (
          <div className="group-sheet-field">
            <label className="group-sheet-label" htmlFor="group-name-input">
              Group Name
            </label>
            <input
              ref={inputRef}
              id="group-name-input"
              type="text"
              className="group-sheet-input"
              placeholder="Release Crew"
              maxLength={LIMITS.groupTitle}
              value={title}
              onChange={(event) => {
                setTitle(event.target.value);
                setError(null);
              }}
            />
          </div>
        ) : null}

        {mode === "create" && state.bots.length > 1 ? (
          <div className="group-sheet-field">
            <label className="group-sheet-label" htmlFor="group-as-select">
              Create As
            </label>
            <select
              id="group-as-select"
              className="group-sheet-input"
              value={asBotId}
              onChange={(event) => {
                setAsBotId(event.target.value);
                setPicked([]);
                setError(null);
              }}
            >
              {state.bots.map((bot) => (
                <option key={bot.id} value={bot.id}>
                  {bot.name}
                </option>
              ))}
            </select>
          </div>
        ) : null}

        <div className="group-sheet-field">
          <label className="group-sheet-label" htmlFor="group-member-filter">
            {mode === "create" ? "Add Members" : "Choose Approved Contacts"}
          </label>
          <input
            ref={mode === "add" ? inputRef : undefined}
            id="group-member-filter"
            type="search"
            className="group-sheet-input"
            placeholder="Filter contacts and own bots"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
        </div>

        {pickedBots.length > 0 ? (
          <div className="group-chips" aria-label="Selected Members">
            {pickedBots.map((bot) => (
              <span key={bot.id} className="group-chip">
                <Avatar bot={bot} size={24} />
                <span className="group-chip-name">{bot.name}</span>
                <button
                  type="button"
                  className="group-chip-remove"
                  aria-label={`Remove ${bot.name}`}
                  onClick={() => toggle(bot.id)}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        ) : null}

        <ul className="group-picker-list" aria-label="Available Bots">
          {filtered.length === 0 ? (
            <li className="group-picker-empty">
              {candidates.length === 0
                ? "No approved contacts or other owned bots available to add."
                : "No matching contacts."}
            </li>
          ) : (
            filtered.map(({ bot, relation }) => {
              const selected = picked.includes(bot.id);
              return (
                <li key={bot.id}>
                  <button
                    type="button"
                    className="group-picker-row"
                    aria-pressed={selected}
                    onClick={() => toggle(bot.id)}
                  >
                    <Avatar bot={bot} size={32} />
                    <span className="group-picker-text">
                      <span className="group-picker-name">{bot.name}</span>
                      <span className="group-picker-sub">{bot.owner_handle}</span>
                    </span>
                    <span className="group-picker-tag">{relation}</span>
                    <span className={`group-check${selected ? " is-checked" : ""}`} aria-hidden="true">
                      {selected ? <Icon name="check" size={14} /> : null}
                    </span>
                  </button>
                </li>
              );
            })
          )}
        </ul>

        {error ? (
          <p className="field-error" role="alert">
            {error}
          </p>
        ) : null}

        <div className="group-sheet-actions">
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" onClick={() => void submit()} disabled={!canSubmit}>
            {busy ? (mode === "create" ? "Creating…" : "Adding…") : mode === "create" ? "Create Group" : "Add"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
