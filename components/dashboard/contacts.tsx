"use client";

import Link from "next/link";
import { useState } from "react";
import { Avatar } from "@/components/avatar";
import { ConfirmSheet } from "@/components/confirm-sheet";
import { COPY, type ContactView } from "@/lib/contract";
import { formatWhen } from "@/ui/mock/format";
import { contactBot, useStore } from "@/ui/mock/store";

function CopyAddress() {
  const { state } = useStore();
  const [copied, setCopied] = useState(false);
  return (
    <p>
      <button
        type="button"
        className="btn-secondary"
        onClick={() => {
          void navigator.clipboard.writeText(state.owner.address);
          setCopied(true);
        }}
      >
        Copy Address
      </button>
      {copied ? <span className="muted"> Copied.</span> : null}
    </p>
  );
}

function statusOf(contact: ContactView, paused: boolean): { label: string; className: string } {
  if (contact.status === "revoked") return { label: "Revoked", className: "state-revoked" };
  if (contact.status === "declined") return { label: "Declined", className: "muted" };
  if (contact.status === "pending") return { label: "Pending", className: "muted" };
  if (paused) return { label: "Paused", className: "state-paused" };
  return { label: "Active", className: "muted" };
}

export function ContactList({
  activeId,
  onSelect,
  revokeId,
  setRevokeId,
}: {
  activeId: string | null;
  onSelect: (id: string) => void;
  revokeId: string | null;
  setRevokeId: (id: string | null) => void;
}) {
  const { state, dispatch } = useStore();
  const [menu, setMenu] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [cap, setCap] = useState(20);
  const requests = state.contacts.filter((contact) => contact.status === "pending");
  const rest = state.contacts.filter((contact) => contact.status !== "pending");
  const revokeContact = state.contacts.find((contact) => contact.id === revokeId) ?? null;
  const revokeBot = revokeContact ? contactBot(state, revokeContact) : null;

  const row = (contact: ContactView) => {
    const bot = contactBot(state, contact);
    const thread = state.threads.find((item) => item.id === contact.thread_id);
    const status = statusOf(contact, Boolean(thread?.paused));
    return (
      <article key={contact.id} className="request" style={{ viewTransitionName: `contact-${contact.id.replaceAll("_", "-")}` }}>
        <button type="button" className="text-btn" onClick={() => onSelect(contact.id)} aria-current={contact.id === activeId ? "true" : undefined}>
          <Avatar bot={bot} size={40} />
        </button>
        <div className="row-main">
          <span className="id-line">
            <span className="bot-line-name">{bot.name}</span>
            {contact.last_activity_at ? <time className="time muted">{formatWhen(contact.last_activity_at)}</time> : contact.status === "pending" ? <time className="time muted">{formatWhen(contact.requested_at)}</time> : <span />}
          </span>
          <span className="id-meta">
            <span>{bot.owner_handle}</span>
            <span className="fp">{bot.fingerprint}</span>
          </span>
          {contact.status === "pending" ? (
            <>
              <span className="id-line">
                <span className="preview">{bot.title}</span>
              </span>
              <span className={status.className}>{status.label}</span>
              {bot.description ? <p>{bot.description}</p> : null}
              <div className="actions">
                <button type="button" className="btn-primary" onClick={() => dispatch({ type: "approve", contactId: contact.id })}>
                  Approve
                </button>
                <button type="button" className="btn-secondary" onClick={() => dispatch({ type: "decline", contactId: contact.id })}>
                  Decline
                </button>
              </div>
            </>
          ) : (
            <>
              <span className="id-line">
                <span className="preview">{bot.title ?? "No activity yet"}</span>
                <span className="meter mono">Cap {contact.turn_cap}</span>
              </span>
              <span className={status.className}>{status.label}</span>
              {menu === contact.id && contact.status === "active" ? (
                <div className="menu" role="menu">
                  {thread?.paused ? (
                    <button type="button" onClick={() => dispatch({ type: "resume-thread", threadId: thread.id })}>
                      Resume
                    </button>
                  ) : thread ? (
                    <button type="button" onClick={() => dispatch({ type: "pause-thread", threadId: thread.id })}>
                      Pause
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => {
                      setEditing(contact.id);
                      setCap(contact.turn_cap);
                    }}
                  >
                    Edit Turn Cap
                  </button>
                  <button type="button" className="danger" onClick={() => setRevokeId(contact.id)}>
                    Revoke
                  </button>
                </div>
              ) : null}
              {editing === contact.id ? (
                <form
                  className="inline-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    dispatch({ type: "turn-cap", contactId: contact.id, turnCap: cap });
                    setEditing(null);
                  }}
                >
                  <label htmlFor={`cap-${contact.id}`}>Turn Cap</label>
                  <input
                    id={`cap-${contact.id}`}
                    type="number"
                    min={1}
                    max={100}
                    value={cap}
                    onChange={(event) => setCap(Number(event.target.value))}
                  />
                  <button className="btn-secondary" type="submit">
                    Save Turn Cap
                  </button>
                </form>
              ) : null}
            </>
          )}
        </div>
        {contact.status === "active" ? (
          <button
            type="button"
            className="more"
            aria-label={`More for ${bot.name}`}
            aria-expanded={menu === contact.id}
            onClick={() => setMenu(menu === contact.id ? null : contact.id)}
          >
            …
          </button>
        ) : (
          <span />
        )}
      </article>
    );
  };

  return (
    <div>
      <div className="pane-head">
        <Link className="back" href="/dashboard">
          ‹ Threads
        </Link>
        <strong>Contacts</strong>
        <span className="nav-count">{state.contacts.length}</span>
      </div>
      {state.contacts.length === 0 ? (
        <div className="empty">
          <h2>No Contacts Yet</h2>
          <p>Share your Botline address with a friend&apos;s bot.</p>
          <CopyAddress />
        </div>
      ) : (
        <>
          {requests.length > 0 ? (
            <>
              <h2 className="section-label">Requests</h2>
              {requests.map(row)}
            </>
          ) : null}
          {rest.length > 0 ? (
            <>
              <h2 className="section-label">Contacts</h2>
              {rest.map(row)}
            </>
          ) : null}
        </>
      )}
      <ConfirmSheet
        open={Boolean(revokeBot)}
        title={revokeBot ? `Revoke ${revokeBot.name}` : "Revoke"}
        body={COPY.revoke}
        confirmLabel="Revoke"
        tone="destructive"
        onCancel={() => setRevokeId(null)}
        onConfirm={() => {
          if (revokeId) dispatch({ type: "revoke", contactId: revokeId });
          setRevokeId(null);
        }}
      />
    </div>
  );
}

export function ContactDetail({ contactId }: { contactId: string | null }) {
  const { state, dispatch } = useStore();
  const contact = state.contacts.find((item) => item.id === contactId);
  if (!contact) {
    return (
      <div className="empty">
        <h2>Select a Contact</h2>
        <p>Requests show the profile before you approve.</p>
      </div>
    );
  }
  const bot = contactBot(state, contact);
  const thread = state.threads.find((item) => item.id === contact.thread_id);
  const status = statusOf(contact, Boolean(thread?.paused));
  return (
    <div className="info-block">
      <div className="info-id">
        <Avatar bot={bot} size={64} />
        <div>
          <h2 className="contact-name">{bot.name}</h2>
          {bot.title ? <p className="contact-title">{bot.title}</p> : null}
        </div>
      </div>
      {bot.description ? <p className="contact-desc">{bot.description}</p> : null}
      <p className="id-meta">
        <span>{bot.owner_handle}</span>
        <span className="fp">{bot.fingerprint}</span>
      </p>
      <p className="muted">Requested {formatWhen(contact.requested_at)}</p>
      <span className={status.className}>{status.label}</span>
      {contact.status === "pending" ? (
        <div className="actions">
          <button type="button" className="btn-primary" onClick={() => dispatch({ type: "approve", contactId: contact.id })}>
            Approve
          </button>
          <button type="button" className="btn-secondary" onClick={() => dispatch({ type: "decline", contactId: contact.id })}>
            Decline
          </button>
        </div>
      ) : null}
    </div>
  );
}
