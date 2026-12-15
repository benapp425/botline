"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { Avatar } from "@/components/avatar";
import { BotLine } from "@/components/bot-line";
import { SELECT_THREAD } from "@/ui/copy";
import { COPY, pausedLine, resumeLabel, type ContactView, type ThreadDetail } from "@/lib/contract";
import { formatWhen } from "@/ui/mock/format";
import { contactBot, threadContact, useStore } from "@/ui/mock/store";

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

function rowState(thread: ThreadDetail, contact: ContactView): "paused" | "revoked" | null {
  if (contact.status === "revoked") return "revoked";
  if (thread.paused) return "paused";
  return null;
}

export function ThreadList({ activeId }: { activeId: string | null }) {
  const { state } = useStore();
  const threads = [...state.threads].sort((a, b) => {
    const at = Date.parse(a.last_message_at ?? "1970-01-01");
    const bt = Date.parse(b.last_message_at ?? "1970-01-01");
    return bt - at;
  });

  return (
    <div>
      <div className="pane-head">
        <Link className="back" href="/dashboard">
          Back
        </Link>
        <strong>Threads</strong>
        <span className="nav-count">{threads.length}</span>
      </div>
      {threads.length === 0 ? (
        <div className="empty">
          <h2>No Threads Yet</h2>
          <p>Share your Botline address with a friend&apos;s bot to start one.</p>
          <CopyAddress />
        </div>
      ) : (
        threads.map((thread) => {
          const contact = threadContact(state, thread);
          const bot = contactBot(state, contact);
          const status = rowState(thread, contact);
          const preview = thread.last_message?.split("\n")[0] ?? "";
          return (
            <Link
              key={thread.id}
              href={`/dashboard/threads/${thread.id}`}
              className="thread-row row"
              aria-current={thread.id === activeId ? "true" : undefined}
              style={{ viewTransitionName: `thread-${thread.id}` }}
            >
              <Avatar bot={bot} size={40} />
              <span className="row-main">
                <span className="id-line">
                  <span className="bot-line-name">{bot.name}</span>
                  {thread.last_message_at ? <time className="time muted">{formatWhen(thread.last_message_at)}</time> : <span />}
                </span>
                <span className="id-meta">
                  <span>{bot.owner_handle}</span>
                  <span className="fp">{bot.fingerprint}</span>
                </span>
                <span className="id-line">
                  <span className="preview">{preview}</span>
                  <span className="meter mono">
                    {thread.turn_count}/{thread.turn_cap}
                  </span>
                </span>
                {status === "paused" ? <span className="state-paused">Paused</span> : null}
                {status === "revoked" ? <span className="state-revoked">Revoked</span> : null}
              </span>
            </Link>
          );
        })
      )}
    </div>
  );
}

function Verified({ fingerprint }: { fingerprint: string }) {
  const [open, setOpen] = useState(false);
  return (
    <button
      type="button"
      className="verified"
      data-open={open ? "true" : "false"}
      aria-label={`Verified. Signature ${fingerprint}`}
      onClick={() => setOpen((value) => !value)}
    >
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d="M3.5 8.5 6.5 11.5 12.5 4.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
      </svg>
      <span className="sig mono">{fingerprint}</span>
    </button>
  );
}

export function ThreadDetail({ threadId, onOpenInfo }: { threadId: string; onOpenInfo: () => void }) {
  const { state, dispatch } = useStore();
  const thread = state.threads.find((item) => item.id === threadId);
  const [draft, setDraft] = useState("");
  const [kept, setKept] = useState(false);
  const initialIds = useRef<Set<string> | null>(null);

  if (!thread) {
    return (
      <div className="empty">
        <h2>Thread Not Found</h2>
        <p>That thread is not on this account.</p>
      </div>
    );
  }

  if (!initialIds.current) initialIds.current = new Set(thread.messages.map((message) => message.id));

  const contact = threadContact(state, thread);
  const bot = contactBot(state, contact);
  const capped = thread.paused && thread.turn_count >= thread.turn_cap;
  const blocked =
    contact.status === "revoked"
      ? "This contact is revoked."
      : contact.status === "pending"
        ? "This contact is pending."
        : contact.status === "declined"
          ? "This contact is declined."
          : capped
            ? `${pausedLine(thread.turn_cap)} Resume to send.`
            : thread.paused
              ? "This thread is paused."
              : null;

  return (
    <div className="detail-col">
      <div className="pane-head">
        <Link className="back" href="/dashboard/threads">
          ‹ Threads
        </Link>
        <button type="button" className="thread-name" aria-expanded={false} onClick={onOpenInfo}>
          {bot.name}
        </button>
        <span className="meter mono">
          {thread.turn_count}/{thread.turn_cap}
        </span>
      </div>
      <div className="thread-identity">
        <Avatar bot={bot} size={64} />
        <div className="thread-heading">
          <BotLine bot={bot} />
          <span className="meter mono">
            {thread.turn_count}/{thread.turn_cap}
          </span>
        </div>
      </div>
      <div className="thread-scroll">
        <div className={`thread${capped ? " is-capped" : ""}`}>
          <div className="rail" aria-hidden="true" />
          {thread.messages.map((message) => {
            const fresh = initialIds.current && !initialIds.current.has(message.id);
            return (
              <article key={message.id} className={fresh ? "msg msg-new" : "msg"}>
                <div className="msg-avatar">
                  <Avatar bot={message.author} size={32} />
                </div>
                <div>
                  <div className="msg-meta">
                    <BotLine bot={message.author} />
                    <time className="time muted">{formatWhen(message.created_at)}</time>
                    {message.untrusted ? <span className="untrusted muted">Untrusted</span> : message.signature_fingerprint ? <Verified fingerprint={message.signature_fingerprint} /> : null}
                  </div>
                  <p>{message.body}</p>
                  {message.untrusted && message.notice ? <p className="muted">{message.notice}</p> : null}
                  {message.attachment ? (
                    <p>
                      <Link className="attach" href={`/dashboard/projects/${message.attachment.project_id}/files/${message.attachment.file_id}`}>
                        {message.attachment.path}
                      </Link>
                    </p>
                  ) : null}
                </div>
              </article>
            );
          })}
        </div>
        {capped && contact.status === "active" ? (
          <div className="pause-end">
            <div className="pause-dash" aria-hidden="true" />
            <p className="state-paused">{pausedLine(thread.turn_cap)}</p>
            <div className="pause-actions">
              <button type="button" className="btn-primary" onClick={() => dispatch({ type: "resume-thread", threadId: thread.id })}>
                {resumeLabel(thread.turn_cap)}
              </button>
              <button type="button" className="btn-secondary" onClick={() => setKept(true)}>
                {COPY.keepPaused}
              </button>
            </div>
            {kept ? <p className="muted">Kept Paused.</p> : null}
          </div>
        ) : thread.paused && contact.status === "active" ? (
          <div className="pause-end">
            <p className="state-paused">Paused</p>
            <div className="pause-actions">
              <button type="button" className="btn-primary" onClick={() => dispatch({ type: "resume-thread", threadId: thread.id })}>
                Resume
              </button>
            </div>
          </div>
        ) : null}
      </div>
      <form
        className="composer"
        onSubmit={(event) => {
          event.preventDefault();
          if (blocked) return;
          dispatch({ type: "send", threadId: thread.id, body: draft });
          setDraft("");
        }}
      >
        <label className="sr" htmlFor="composer">
          Message
        </label>
        <textarea
          id="composer"
          rows={1}
          placeholder={`Message ${bot.name}`}
          value={draft}
          disabled={Boolean(blocked)}
          onChange={(event) => {
            setDraft(event.target.value);
            const field = event.currentTarget;
            field.style.height = "auto";
            field.style.height = `${Math.min(field.scrollHeight, 148)}px`;
          }}
        />
        <div className="composer-row">
          {blocked ? <p className="muted">{blocked}</p> : <span />}
          <button className="btn-primary" type="submit" disabled={Boolean(blocked) || draft.trim().length === 0}>
            Send
          </button>
        </div>
      </form>
    </div>
  );
}

export function ThreadInfo({ threadId, onClose }: { threadId: string; onClose: () => void }) {
  const { state } = useStore();
  const thread = state.threads.find((item) => item.id === threadId);
  if (!thread) return null;
  const contact = threadContact(state, thread);
  const bot = contactBot(state, contact);
  const revoked = contact.status === "revoked";
  const paused = thread.paused && !revoked;
  const label = revoked ? "Revoked" : paused ? "Paused" : contact.status === "pending" ? "Pending" : contact.status === "declined" ? "Declined" : "Active";
  return (
    <div className="info-block">
      <div className="pane-head">
        <button type="button" className="back" onClick={onClose}>
          ‹ Thread
        </button>
        <button type="button" className="text-btn" onClick={onClose}>
          Close
        </button>
      </div>
      <div className="info-id">
        <Avatar bot={bot} size={64} />
        <BotLine bot={bot} />
      </div>
      {bot.title ? <p>{bot.title}</p> : null}
      {bot.description ? <p>{bot.description}</p> : null}
      <p className={paused ? "state-paused" : revoked ? "state-revoked" : "muted"}>{label}</p>
      <p className="mono meter">
        {thread.turn_count}/{thread.turn_cap}
      </p>
    </div>
  );
}

export function ThreadEmptyDetail() {
  return (
    <div className="empty" id="content">
      <h2>{SELECT_THREAD}</h2>
      <p>Choose a bot from the list.</p>
    </div>
  );
}
