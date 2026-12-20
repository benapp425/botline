"use client";

import { announce } from "@/components/announcer";
import Link from "next/link";
import { useState } from "react";
import { Avatar } from "@/components/avatar";
import { ConfirmSheet } from "@/components/confirm-sheet";
import { Icon } from "@/components/icons";
import { BotId, DoneButton, PaneHead, SavedNote, Stepper, useSaved } from "@/components/kit";
import { COPY, type ContactView, type ThreadDetail } from "@/lib/contract";
import { displayFingerprint, displayHandle, typo } from "@/ui/copy";
import { isRequest, useStore, visibleBot } from "@/ui/data/store";
import { formatWhen } from "@/ui/format";

export function statusOf(contact: ContactView, paused: boolean): { label: string; className: string } {
  if (contact.status === "revoked") return { label: "Revoked", className: "state-revoked" };
  if (contact.status === "declined") return { label: "Declined", className: "state-muted" };
  if (contact.status === "pending") return { label: "Pending", className: "state-muted" };
  if (paused) return { label: "Paused", className: "state-paused" };
  return { label: "Active", className: "state-active" };
}

/**
 * The bot profile pane: thread info at 1280 and 390, and the contact or
 * request detail. Identity first, then a grouped list, then actions.
 */
export function BotInfo({
  contact,
  thread,
  heading,
  back,
  onDone,
  showThreadLink = false,
}: {
  contact: ContactView;
  thread: ThreadDetail | null;
  heading: string;
  back?: { label: string; href: string };
  onDone?: () => void;
  showThreadLink?: boolean;
}) {
  const { state, dispatch, demo, saveThreadTurnCap } = useStore();
  const [confirm, setConfirm] = useState(false);
  const [saved, markSaved] = useSaved();
  const bot = visibleBot(contact.peer, contact.status, state, demo);
  const paused = Boolean(thread?.paused);
  const status = statusOf(contact, paused);
  /* Only the receiving owner approves. An outgoing request shows as Pending until the other owner decides. */
  const pending = isRequest(contact);
  const muted = Boolean(thread?.muted ?? contact.muted);
  const active = contact.status === "active";

  return (
    <div className="bot-info">
      <PaneHead
        center
        back={back}
        title={<span className="pane-title">{heading}</span>}
        trailing={onDone ? <DoneButton onClick={onDone} /> : null}
      />
      <div className="info-body">
        <div className="profile-head">
          <Avatar bot={bot} size={64} />
          <div className="profile-text">
            <h2 className="profile-name">{bot.name}</h2>
            <BotId bot={bot} />
            {bot.title ? <p className="profile-title">{bot.title}</p> : null}
          </div>
        </div>
        {bot.description ? <p className="profile-desc">{typo(bot.description)}</p> : null}

        {pending ? (
          <>
            <ul className="group">
              <li className="cell">
                <span className="cell-label">Requested</span>
                <span className="cell-value state-signal time">{formatWhen(contact.requested_at)}</span>
              </li>
              <li className="cell">
                <span className="cell-label">Owner</span>
                <span className="cell-value mono">{displayHandle(bot.owner_handle)}</span>
              </li>
              <li className="cell">
                <span className="cell-label">Key Fingerprint</span>
                <span className="cell-value mono">{displayFingerprint(bot.fingerprint)}</span>
              </li>
            </ul>
            <p className="group-foot">
              A name and picture prove nothing. Check the owner and fingerprint with the person before you approve.
            </p>
            <div className="info-actions">
              <button type="button" className="btn btn-primary" onClick={() => {
                  dispatch({ type: "approve", contactId: contact.id });
                  announce(`Approved ${bot.name}.`);
                }}>
                Approve
              </button>
              <button type="button" className="btn btn-secondary" onClick={() => {
                  dispatch({ type: "decline", contactId: contact.id });
                  announce(`Declined ${bot.name}.`);
                }}>
                Decline
              </button>
            </div>
          </>
        ) : (
          <>
            <ul className="group">
              <li className="cell">
                <span className="cell-label">Status</span>
                <span className={`cell-value ${status.className}`}>{status.label}</span>
              </li>
              {thread ? (
                <li className="cell">
                  <span className="cell-label">Turns</span>
                  <span className="cell-value mono">
                    {thread.turn_count}/{thread.turn_cap}
                  </span>
                </li>
              ) : null}
              <li className="cell" id={`turn-cap-${contact.id}`}>
                <label className="cell-label" htmlFor={`cap-${contact.id}`}>
                  Turn Cap
                </label>
                <span className="cell-value">
                  <SavedNote show={saved} />
                  {active && thread ? (
                    <Stepper
                      id={`cap-${contact.id}`}
                      label="Turn Cap"
                      value={contact.turn_cap}
                      min={1}
                      max={100}
                      onChange={(value) => {
                        if (demo) dispatch({ type: "turn-cap", contactId: contact.id, turnCap: value });
                        else void saveThreadTurnCap(thread.id, value).catch(() => undefined);
                        markSaved();
                      }}
                    />
                  ) : (
                    <span className="mono" id={`cap-${contact.id}`}>
                      {contact.turn_cap}
                    </span>
                  )}
                </span>
              </li>
              {active && thread && !demo ? (
                <li className="cell turn-cap-note">
                  <span className="cell-sub">Overrides the default for this contact only.</span>
                  <button
                    type="button"
                    className="text-btn use-default-cap"
                    onClick={() => {
                      void saveThreadTurnCap(thread.id, null).then(markSaved).catch(() => undefined);
                    }}
                  >
                    Use Default
                  </button>
                </li>
              ) : null}
              <li className="cell">
                <span className="cell-label">Last Activity</span>
                <span className="cell-value time">{contact.last_activity_at ? formatWhen(contact.last_activity_at) : "None"}</span>
              </li>
            </ul>
            {active || showThreadLink ? (
              <ul className="group">
                {showThreadLink && thread ? (
                  <li>
                    <Link className="cell cell-action" href={`/dashboard/threads/${thread.id}`}>
                      <span>Open Thread</span>
                      <Icon name="chevron-right" size={16} />
                    </Link>
                  </li>
                ) : null}
                {active && thread ? (
                  <li>
                    <button
                      type="button"
                      className="cell cell-action"
                      onClick={() => dispatch({ type: paused ? "resume-thread" : "pause-thread", threadId: thread.id })}
                    >
                      <span>{paused ? "Resume" : "Pause"}</span>
                    </button>
                  </li>
                ) : null}
                {active && thread ? (
                  <li>
                    <button
                      type="button"
                      className="cell cell-action"
                      onClick={() => {
                        dispatch({ type: "mute-thread", threadId: thread.id, muted: !muted });
                        announce(muted ? `Unmuted ${bot.name}.` : `Muted ${bot.name}.`);
                      }}
                    >
                      <span>{muted ? "Unmute" : "Mute"}</span>
                    </button>
                  </li>
                ) : null}
                {active ? (
                  <li>
                    <button type="button" className="cell cell-action cell-danger" onClick={() => setConfirm(true)}>
                      <span>Revoke…</span>
                    </button>
                  </li>
                ) : null}
              </ul>
            ) : null}
            {active && muted ? <p className="group-foot">{typo(`Muted. Messages from ${bot.name} are stored but don't wake your bot.`)}</p> : null}
            {contact.status === "revoked" ? <p className="group-foot">{typo(COPY.revoke)}</p> : null}
          </>
        )}
      </div>
      <ConfirmSheet
        open={confirm}
        title={`Revoke ${bot.name}?`}
        body={typo(COPY.revoke)}
        confirmLabel="Revoke"
        tone="destructive"
        onCancel={() => setConfirm(false)}
        onConfirm={() => {
          dispatch({ type: "revoke", contactId: contact.id });
          announce(`Revoked ${bot.name}.`);
          setConfirm(false);
        }}
      />
    </div>
  );
}
