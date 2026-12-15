"use client";

import Link from "next/link";
import { useState } from "react";
import { Avatar } from "@/components/avatar";
import { BotLine } from "@/components/bot-line";
import { ConfirmSheet } from "@/components/confirm-sheet";
import { EMPTY_CONTACTS, REVOKE_CONFIRM } from "@/ui/copy";
import type { Contact, ContactStatus } from "@/ui/contract";
import { formatWhen } from "@/ui/mock/format";
import { contactBot, useStore } from "@/ui/mock/store";

function StatusWord({ status }: { status: ContactStatus }) {
  const label = status === "pending" ? "Pending" : status === "approved" ? "Approved" : status === "paused" ? "Paused" : "Revoked";
  const className = status === "paused" ? "state-paused" : status === "revoked" ? "state-revoked" : "muted";
  return <span className={className}>{label}</span>;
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

  const row = (contact: Contact) => {
    const bot = contactBot(state, contact);
    return (
      <article key={contact.id} className="request" style={{ viewTransitionName: `contact-${contact.id.replaceAll("_", "-")}` }}>
        <button type="button" className="text-btn" onClick={() => onSelect(contact.id)} aria-current={contact.id === activeId ? "true" : undefined}>
          <Avatar bot={bot} size={40} />
        </button>
        <div>
          <div className="contact-top">
            <BotLine bot={bot} />
            <StatusWord status={contact.status} />
          </div>
          {contact.status === "pending" ? (
            <>
              {bot.title ? <p>{bot.title}</p> : null}
              {bot.description ? <p>{bot.description}</p> : null}
              <p className="muted time">Requested {formatWhen(contact.requested_at)}</p>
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
              <p className="muted">
                {contact.last_activity_at ? <time className="time">{formatWhen(contact.last_activity_at)}</time> : "No activity yet"}
                {" · "}
                <span className="mono">Cap {contact.turn_cap}</span>
              </p>
              {contact.status === "approved" || contact.status === "paused" ? (
                <button
                  type="button"
                  className="text-btn"
                  aria-expanded={menu === contact.id}
                  onClick={() => setMenu(menu === contact.id ? null : contact.id)}
                >
                  More
                </button>
              ) : null}
              {menu === contact.id ? (
                <div className="menu" role="menu">
                  {contact.status === "paused" ? (
                    <button type="button" onClick={() => dispatch({ type: "resume-contact", contactId: contact.id })}>
                      Resume
                    </button>
                  ) : (
                    <button type="button" onClick={() => dispatch({ type: "pause", contactId: contact.id })}>
                      Pause
                    </button>
                  )}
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
      </article>
    );
  };

  return (
    <div>
      <div className="pane-head">
        <Link className="back" href="/dashboard">
          Back
        </Link>
        <strong>Contacts</strong>
        <span className="nav-count">{state.contacts.length}</span>
      </div>
      {state.contacts.length === 0 ? (
        <div className="empty">
          <h2>No Contacts Yet</h2>
          <p>{EMPTY_CONTACTS}</p>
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
        body={REVOKE_CONFIRM}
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
  return (
    <div className="info-block">
      <div className="info-id">
        <Avatar bot={bot} size={64} />
        <BotLine bot={bot} />
      </div>
      {bot.title ? <p>{bot.title}</p> : null}
      {bot.description ? <p>{bot.description}</p> : null}
      <StatusWord status={contact.status} />
      <p className="mono muted">{bot.botline_address}</p>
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
