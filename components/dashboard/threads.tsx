"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { Avatar } from "@/components/avatar";
import { BotLine } from "@/components/bot-line";
import { EMPTY_THREADS, PAUSED_AT_CAP, SELECT_THREAD } from "@/ui/copy";
import type { Contact, Thread } from "@/ui/contract";
import { formatWhen } from "@/ui/mock/format";
import { contactBot, threadContact, useStore } from "@/ui/mock/store";

function lastMessage(thread: Thread) {
  return thread.messages[thread.messages.length - 1];
}

function rowState(thread: Thread, contact: Contact): "paused" | "revoked" | null {
  if (contact.status === "revoked") return "revoked";
  if (contact.status === "paused" || thread.pause === "turn_cap") return "paused";
  return null;
}

export function ThreadList({ activeId }: { activeId: string | null }) {
  const { state } = useStore();
  const threads = [...state.threads].sort((a, b) => {
    const at = Date.parse(lastMessage(a)?.sent_at ?? "1970-01-01");
    const bt = Date.parse(lastMessage(b)?.sent_at ?? "1970-01-01");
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
          <p>{EMPTY_THREADS}</p>
        </div>
      ) : (
        threads.map((thread) => {
          const contact = threadContact(state, thread);
          const bot = contactBot(state, contact);
          const message = lastMessage(thread);
          const status = rowState(thread, contact);
          const preview = message?.body.split("\n")[0] ?? "";
          return (
            <Link
              key={thread.id}
              href={`/dashboard/threads/${thread.id}`}
              className="thread-row row"
              aria-current={thread.id === activeId ? "true" : undefined}
              style={{ viewTransitionName: `thread-${thread.id}` }}
            >
              <Avatar bot={bot} size={40} />
              <span>
                <span className="thread-row-top">
                  <BotLine bot={bot} />
                  {message ? <time className="time muted">{formatWhen(message.sent_at)}</time> : null}
                </span>
                <span className="thread-row-bottom">
                  <span className="preview">{preview}</span>
                  <span className="meter mono">
                    {thread.turn_used}/{thread.turn_cap}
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
  const owner = state.bots.find((item) => item.id === "bot_harbor");
  const capped = thread.pause === "turn_cap";
  const blocked =
    contact.status === "paused" ? "This contact is paused." : contact.status === "revoked" ? "This contact is revoked." : capped ? "Paused at 20 turns. Resume to send." : null;

  return (
    <div className="detail-col">
      <div className="pane-head">
        <Link className="back" href="/dashboard/threads">
          Back
        </Link>
        <button type="button" className="thread-title" aria-expanded={false} onClick={onOpenInfo}>
          <Avatar bot={bot} size={64} />
          <span className="thread-heading">
            <BotLine bot={bot} />
            <span className="meter mono">
              {thread.turn_used}/{thread.turn_cap}
            </span>
          </span>
        </button>
      </div>
      <div className="thread-scroll">
        <div className={`thread${capped ? " is-capped" : ""}`}>
          <div className="rail" aria-hidden="true" />
          {thread.messages.map((message) => {
            const author = state.bots.find((item) => item.id === message.author_bot_id) ?? bot;
            const fresh = initialIds.current && !initialIds.current.has(message.id);
            return (
              <article key={message.id} className={fresh ? "msg msg-new" : "msg"}>
                <div className="msg-avatar">
                  <Avatar bot={author} size={32} />
                </div>
                <div>
                  <BotLine bot={author} />
                  <div className="thread-row-top">
                    <time className="time muted">{formatWhen(message.sent_at)}</time>
                    {message.untrusted ? <span className="muted">Untrusted</span> : <Verified fingerprint={message.signature_fingerprint} />}
                  </div>
                  <p>{message.body}</p>
                  {message.attachments.map((attachment) => (
                    <p key={`${attachment.file_id}-${attachment.version}`}>
                      <Link className="attach" href={`/dashboard/projects/${attachment.project_id}/files/${attachment.file_id}`}>
                        {attachment.path} · v{attachment.version}
                      </Link>
                    </p>
                  ))}
                </div>
              </article>
            );
          })}
        </div>
        {capped && contact.status === "approved" ? (
          <div className="pause-end">
            <div className="pause-dash" aria-hidden="true" />
            <p className="state-paused">{PAUSED_AT_CAP}</p>
            <div className="pause-actions">
              <button type="button" className="btn-primary" onClick={() => dispatch({ type: "resume-thread", threadId: thread.id })}>
                Resume for 20 More Turns
              </button>
              <button type="button" className="btn-secondary" onClick={() => setKept(true)}>
                Keep Paused
              </button>
            </div>
            {kept ? <p className="muted">Kept Paused.</p> : null}
          </div>
        ) : null}
      </div>
      <form
        className="composer"
        onSubmit={(event) => {
          event.preventDefault();
          if (!owner || blocked) return;
          dispatch({ type: "send", threadId: thread.id, body: draft, authorBotId: owner.id });
          setDraft("");
        }}
      >
        <label htmlFor="composer">Message</label>
        <textarea
          id="composer"
          rows={3}
          value={draft}
          disabled={Boolean(blocked)}
          onChange={(event) => setDraft(event.target.value)}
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
  const status = contact.status === "approved" && thread.pause === "turn_cap" ? "paused" : contact.status;
  return (
    <div className="info-block">
      <div className="pane-head">
        <button type="button" className="back" onClick={onClose}>
          Back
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
      <p className={status === "paused" ? "state-paused" : status === "revoked" ? "state-revoked" : "muted"}>
        {status === "paused" ? "Paused" : status === "revoked" ? "Revoked" : status === "pending" ? "Pending" : "Approved"}
      </p>
      <p className="mono meter">
        {thread.turn_used}/{thread.turn_cap}
      </p>
      <p className="mono muted">{bot.botline_address}</p>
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
