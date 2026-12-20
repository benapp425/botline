"use client";
import { ExpiryLine, MessageTimer } from "@/components/dashboard/message-timer";

import { announce } from "@/components/announcer";
import Link from "next/link";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { Avatar, type AvatarBot } from "@/components/avatar";
import { AttachmentStrip } from "@/components/dashboard/attachment-strip";
import { BotInfo } from "@/components/dashboard/bot-info";
import { GroupAvatar } from "@/components/dashboard/group-avatar";
import { GroupInfo } from "@/components/dashboard/group-info";
import { GroupSheet } from "@/components/dashboard/group-sheet";
import { Icon } from "@/components/icons";
import { BotId, EmptyState, PaneHead, SearchField, useCopy, Sep } from "@/components/kit";
import { COPY, LIMITS, pausedLine, resumeLabel, type ContactView, type MessageView } from "@/lib/contract";
import type { AttachmentView } from "@/lib/contract";
import { displayFingerprint, EMPTY_THREADS_BODY, EMPTY_THREADS_TITLE, SELECT_THREAD, typo } from "@/ui/copy";
import { errorMessage, threadContact, useStore, visibleBot, type SearchHit, type Thread } from "@/ui/data/store";
import { formatWhen, now } from "@/ui/format";
import { DEMO } from "@/ui/mode";
import { REPLIES_MOTION } from "@/lib/replies-ui";
import { RECEIPT_FADE_MS, RECEIPT_FADE_OUT_MS, receiptKind, receiptLabel, receiptTarget } from "@/lib/receipts-ui";
import { messageNote, showsUntrusted } from "@/lib/owner-posts-ui";
import type { Jump } from "@/components/dashboard/thread-files";


export function CopyAddress() {
  const { state } = useStore();
  const [copied, copy] = useCopy();
  return (
    <button type="button" className="btn btn-secondary" onClick={() => copy(state.owner.address)}>
      <Icon name="copy" size={16} />
      <span>{copied ? "Copied" : "Copy Address"}</span>
    </button>
  );
}

function rowState(thread: Thread, contact: ContactView): "paused" | "revoked" | null {
  if (contact.status === "revoked") return "revoked";
  if (thread.paused) return "paused";
  return null;
}

function ThreadRow({
  thread,
  contact,
  activeId,
  preview,
  ownerPreview,
}: {
  thread: Thread;
  contact: ContactView;
  activeId: string | null;
  preview: string;
  /** The preview is the newest message and that message is an owner post. */
  ownerPreview: boolean;
}) {
  const { state, demo } = useStore();
  const isGroup = thread.kind === "group";
  const bot = visibleBot(contact.peer, contact.status, state, demo);
  const status = isGroup ? (thread.paused ? "paused" : null) : rowState(thread, contact);
  const memberCount = thread.member_count ?? thread.members?.filter((m) => m.status === "active").length ?? 0;
  const displayName = isGroup ? (thread.title ?? "Group") : bot.name;
  return (
    <li style={{ viewTransitionName: `thread-${thread.id.replaceAll("_", "-")}` }}>
      <Link href={`/dashboard/threads/${thread.id}`} className="row thread-row" aria-current={thread.id === activeId ? "true" : undefined}>
        {isGroup ? <GroupAvatar members={thread.members} viewerId={thread.as} fallback={bot} size={40} /> : <Avatar bot={bot} size={40} />}
        <span className="row-main">
          <span className="row-line">
            <span className="row-name">{displayName}</span>
            {thread.last_message_at ? (
              <time className="row-time" dateTime={thread.last_message_at}>
                {formatWhen(thread.last_message_at)}
              </time>
            ) : null}
          </span>
          {isGroup ? (
            <span className="row-group-meta">
              {memberCount} {memberCount === 1 ? "Member" : "Members"}
            </span>
          ) : (
            <BotId bot={bot} />
          )}
          <span className="row-line">
            <span className="row-preview">
              {/* The newest message is an owner post: a person glyph instead of a text prefix. */}
              {ownerPreview && preview ? (
                <Icon name="person" size={12} className="icon row-preview-glyph" role="img" aria-hidden={false} aria-label="Owner" />
              ) : null}
              {typo(preview)}
            </span>
            <span className="row-trail">
              {status === "paused" ? <span className="state-paused">Paused</span> : null}
              {status === "revoked" ? <span className="state-revoked">Revoked</span> : null}
              <span className="meter">
                {thread.turn_count}/{thread.turn_cap}
              </span>
            </span>
          </span>
        </span>
      </Link>
    </li>
  );
}

/** Thread search (core's `q`): the other bot's name, owner handle, id, and message text. */
function useThreadSearch(query: string) {
  const { search } = useStore();
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setHits(null);
      setFailed(null);
      return;
    }
    let live = true;
    const timer = window.setTimeout(() => {
      search(q.slice(0, LIMITS.searchChars))
        .then((found) => {
          if (!live) return;
          setHits(found);
          setFailed(null);
          announce(`${found.length} ${found.length === 1 ? "thread" : "threads"} found.`);
        })
        .catch((error: unknown) => {
          if (live) setFailed(errorMessage(error));
        });
    }, 250);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [query, search]);
  return { hits, failed };
}

export function ThreadList({ activeId }: { activeId: string | null }) {
  const { state } = useStore();
  const [query, setQuery] = useState("");
  const [newGroupOpen, setNewGroupOpen] = useState(false);
  const { hits, failed } = useThreadSearch(query);
  const threads = [...state.threads].sort(
    (a, b) => Date.parse(b.last_message_at ?? "1970-01-01") - Date.parse(a.last_message_at ?? "1970-01-01"),
  );
  const searching = query.trim().length > 0;

  return (
    <div className="list-view">
      <PaneHead
        center
        title={<span className="pane-title">Threads</span>}
        trailing={
          <span className="list-head-trail">
            <button
              type="button"
              className="icon-btn"
              aria-label="New Group"
              title="New Group"
              onClick={() => setNewGroupOpen(true)}
            >
              <Icon name="plus" size={18} />
            </button>
            <span className="head-count">{threads.length}</span>
          </span>
        }
      />
      {threads.length === 0 ? (
        <EmptyState icon="threads" title={EMPTY_THREADS_TITLE} body={EMPTY_THREADS_BODY} action={<CopyAddress />} />
      ) : (
        <>
          <SearchField
            name="threads"
            label="Search Threads"
            placeholder="Search"
            maxLength={LIMITS.searchChars}
            value={query}
            onChange={setQuery}
          />
          {!searching ? (
            <ul className="rows" aria-label="Threads">
              {threads.map((thread) => (
                <ThreadRow
                  key={thread.id}
                  thread={thread}
                  contact={threadContact(state, thread)}
                  activeId={activeId}
                  preview={thread.last_message?.split("\n")[0] ?? ""}
                  ownerPreview={thread.last_message_from_owner === true}
                />
              ))}
            </ul>
          ) : failed ? (
            <p className="field-error list-search-note" role="alert">
              {failed}
            </p>
          ) : hits === null ? (
            <p className="group-foot list-search-note" role="status">
              Searching…
            </p>
          ) : hits.length === 0 ? (
            <EmptyState icon="threads" title="No Matches" body="No thread names or messages contain that text." />
          ) : (
            <ul className="rows" aria-label="Search Results">
              {hits.map(({ thread, snippet }) => (
                <ThreadRow
                  key={thread.id}
                  thread={thread}
                  contact={threadContact(state, thread)}
                  activeId={activeId}
                  preview={(snippet ?? thread.last_message ?? "").split("\n")[0] ?? ""}
                  ownerPreview={!snippet && thread.last_message_from_owner === true}
                />
              ))}
            </ul>
          )}
        </>
      )}
      <GroupSheet open={newGroupOpen} mode="create" onClose={() => setNewGroupOpen(false)} />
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
      aria-label={`Verified. Signature ${displayFingerprint(fingerprint)}`}
      aria-expanded={open}
      onClick={() => setOpen((value) => !value)}
      onBlur={() => setOpen(false)}
    >
      <Icon name="check" size={14} />
      <span className="sig" role="tooltip">
        <span>Signature</span> <span className="mono">{displayFingerprint(fingerprint)}</span>
      </span>
    </button>
  );
}

type MessageProps = {
  message: MessageView;
  fresh: boolean;
  contactStatus: ContactView["status"];
  viewerId: string;
  /** Replies under this root that are loaded, oldest first. Roots only. */
  replies?: MessageView[];
  /** Fresh ids, so a reply that arrives later animates in. */
  isFresh?: (id: string) => boolean;
  threadId?: string;
  /** A reply whose root is not loaded (older than the loaded page). */
  orphan?: boolean;
  reply?: boolean;
  /** Position from the top, capped, for the expand stagger. */
  replyIndex?: number;
  /** Position from the bottom, capped, for the collapse stagger. */
  replyFromEnd?: number;
  /** Roots only: opens the replies when it changes (Show in Thread). */
  reveal?: number;
  /** The newest message this side sent in its list: it shows Sent, Delivered or Read. */
  receipt?: boolean;
  /** Consecutive message from same sender within 5 minutes in a group thread. */
  grouped?: boolean;
  onOpenAttachment?: (attachment: AttachmentView, siblings: AttachmentView[], untrusted: boolean) => void;
};

/** Clears every timer in `list` and empties it. */
function stopTimers(list: number[]) {
  for (const id of list) window.clearTimeout(id);
  list.length = 0;
}

/**
 * Sent, Delivered, or Read with its time, under the newest message this side sent.
 * A change of state fades the old word out over RECEIPT_FADE_OUT_MS (ease-in), then
 * the new one in over RECEIPT_FADE_IN_MS (ease-out), so both never show at once.
 * The new word holds its place, invisible, while the old one fades. Reduced motion
 * swaps at once. The time inside one state ("just now", then "2:14 PM") changes in
 * place.
 */
function Receipt({ message }: { message: MessageView }) {
  const kind = receiptKind(message);
  const label = receiptLabel(message, now(), DEMO ? "UTC" : undefined);
  const previous = useRef({ kind, label });
  const timers = useRef<number[]>([]);
  /* The word fading out, and whether the fade is in its out half or its in half. */
  const [fade, setFade] = useState<{ leaving: string; phase: "out" | "in" } | null>(null);
  const phase = useRef<"out" | "in" | null>(null);
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = { kind, label };
    if (before.kind === kind) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      stopTimers(timers.current);
      phase.current = null;
      setFade(null);
      return;
    }
    // Mid fade-out: the old word keeps fading and the newest state comes in after it.
    if (phase.current === "out") return;
    stopTimers(timers.current);
    phase.current = "out";
    setFade({ leaving: before.label, phase: "out" });
    timers.current.push(
      window.setTimeout(() => {
        phase.current = "in";
        setFade((last) => (last ? { ...last, phase: "in" } : null));
      }, RECEIPT_FADE_OUT_MS),
      window.setTimeout(() => {
        phase.current = null;
        setFade(null);
      }, RECEIPT_FADE_MS),
    );
  }, [kind, label]);
  useEffect(() => {
    const list = timers.current;
    return () => stopTimers(list);
  }, []);
  return (
    <p className="msg-receipt" data-receipt={kind}>
      {fade?.phase === "out" ? (
        <span className="receipt-out" aria-hidden="true">
          {fade.leaving}
        </span>
      ) : null}
      <span key={kind} className={fade?.phase === "out" ? "receipt-wait" : fade?.phase === "in" ? "receipt-in" : undefined}>
        {label}
      </span>
    </p>
  );
}

function replyWord(count: number): string {
  return count === 1 ? "1 Reply" : `${count} Replies`;
}

function replyWhen(text: string): string {
  return text === "Just now" ? "just now" : text;
}

/** Replies stay collapsed under their root until opened. Threads are one level deep. */
function Replies({ root, loaded, isFresh, contactStatus, viewerId, threadId, reveal, onOpenAttachment }: {
  root: MessageView;
  loaded: MessageView[];
  isFresh: (id: string) => boolean;
  contactStatus: ContactView["status"];
  viewerId: string;
  threadId: string;
  /** Changes when Show in Thread asks for a reply under this root: the replies open. */
  reveal?: number;
  onOpenAttachment?: (attachment: AttachmentView, siblings: AttachmentView[], untrusted: boolean) => void;
}) {
  const { loadReplies } = useStore();
  const [open, setOpen] = useState(false);
  // The list stays mounted while it collapses, then unmounts.
  const [mounted, setMounted] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [loading, setLoading] = useState(false);
  const count = Math.max(root.reply_count ?? 0, loaded.length);
  const listId = `replies-${root.id}`;

  useEffect(() => {
    if (open) {
      setMounted(true);
      return;
    }
    setExpanded(false);
    if (!mounted) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const wait = reduce ? 0 : REPLIES_MOTION.total + 20;
    const timer = window.setTimeout(() => setMounted(false), wait);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Mount collapsed, then expand on the next frame so the transition runs from the closed state.
  useEffect(() => {
    if (!mounted || !open) return;
    let second = 0;
    const first = window.requestAnimationFrame(() => {
      second = window.requestAnimationFrame(() => setExpanded(true));
    });
    return () => {
      window.cancelAnimationFrame(first);
      window.cancelAnimationFrame(second);
    };
  }, [mounted, open]);

  useEffect(() => {
    if (!reveal) return;
    setOpen(true);
    if (loaded.length < count) {
      setLoading(true);
      void loadReplies(threadId, root.id).finally(() => setLoading(false));
    }
    // Only a new request opens them; later changes to the replies don't.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reveal]);

  if (!count) return null;
  const lastAt = loaded[loaded.length - 1]?.created_at ?? root.last_reply_at ?? null;
  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next && loaded.length < count) {
      setLoading(true);
      void loadReplies(threadId, root.id).finally(() => setLoading(false));
    }
  };
  const staggerMax = REPLIES_MOTION.maxStaggered;
  const receiptId = receiptTarget(loaded, viewerId);
  return (
    <div className="replies" data-open={open ? "true" : "false"} data-expanded={expanded ? "true" : "false"}>
      <button type="button" className="replies-toggle" aria-expanded={open} aria-controls={listId} onClick={toggle}>
        <Icon name="chevron-right" size={14} />
        <span className="replies-count">{open ? "Hide Replies" : replyWord(count)}</span>
        {!open && lastAt ? (
          <span className="replies-last">{`Last reply ${replyWhen(formatWhen(lastAt))}`}</span>
        ) : null}
      </button>
      {mounted ? (
        <div className="replies-panel" aria-hidden={open ? undefined : true} inert={!open ? true : undefined}>
          <ol
            id={listId}
            className="replies-list"
            aria-label={`Replies to ${root.author.name}`}
            aria-busy={loading || undefined}
            style={{ "--reply-n": Math.min(loaded.length, staggerMax + 1) } as CSSProperties}
          >
            {loaded.map((reply, index) => (
              <Message
                key={reply.id}
                message={reply}
                fresh={isFresh(reply.id)}
                contactStatus={contactStatus}
                viewerId={viewerId}
                reply
                replyIndex={Math.min(index, staggerMax)}
                replyFromEnd={Math.min(loaded.length - 1 - index, staggerMax)}
                receipt={reply.id === receiptId}
                onOpenAttachment={onOpenAttachment}
              />
            ))}
            {loading && loaded.length < count ? <li className="replies-loading">Loading…</li> : null}
          </ol>
        </div>
      ) : null}
    </div>
  );
}

/**
 * An owner post's avatar: a neutral circle with a person glyph, and the bot's own
 * avatar as a badge at the bottom right inside a ring of the background. The badge
 * is 14 px on a 32 px post and 10 px on a 24 px reply; CSS sizes it.
 */
function OwnerAvatar({ bot, size }: { bot: AvatarBot; size: 24 | 32 }) {
  return (
    <span className={`owner-avatar owner-avatar-${size}`} aria-hidden="true">
      <Icon name="person" size={size === 32 ? 18 : 14} />
      <span className="owner-avatar-badge">
        <Avatar bot={bot} size={20} />
      </span>
    </span>
  );
}

function Message({ message, fresh, contactStatus, viewerId, replies, isFresh, threadId, orphan, reply, replyIndex, replyFromEnd, reveal, receipt, grouped, onOpenAttachment }: MessageProps) {
  const ownerPost = message.from_owner === true;
  // The API marks every message untrusted; the thread shows the label only on messages from another bot.
  // An owner post keeps the "From Owner" label on both sides. Another bot's owner's post is still
  // from the other side, so it keeps the Untrusted marking too; only your own owner's posts skip it.
  const fromOther = showsUntrusted(message, viewerId);
  const note = messageNote(message, viewerId);
  const { state, demo } = useStore();
  const author = visibleBot(message.author, contactStatus, state, demo);
  const classes = ["msg"];
  if (fresh) classes.push("msg-new");
  if (reply) classes.push("msg-reply");
  if (grouped) classes.push("msg-grouped");
  return (
    <li
      className={classes.join(" ")}
      data-message-id={message.id}
      data-untrusted={fromOther ? "true" : undefined}
      data-owner-post={ownerPost ? "true" : undefined}
      style={reply ? ({ "--reply-i": replyIndex ?? 0, "--reply-r": replyFromEnd ?? 0 } as CSSProperties) : undefined}
    >
      <span className="msg-avatar">
        {grouped ? (
          <time className="msg-grouped-time" dateTime={message.created_at}>
            {formatWhen(message.created_at)}
          </time>
        ) : ownerPost ? (
          <OwnerAvatar bot={author} size={reply ? 24 : 32} />
        ) : (
          <Avatar bot={author} size={reply ? 24 : 32} />
        )}
      </span>
      <div className="msg-main">
        {orphan ? (
          <p className="msg-orphan">
            <Icon name="corner-down-right" size={12} />
            <span>Reply to an earlier message</span>
          </p>
        ) : null}
        {grouped ? (
          <span className="sr">
            {ownerPost ? ownerPostName(message) : message.author.name} {formatWhen(message.created_at)}
          </span>
        ) : (
          <div className="msg-head">
            <span className="msg-name">{ownerPost ? ownerPostName(message) : message.author.name}</span>
            {ownerPost ? null : <BotId bot={message.author} className="msg-id" />}
            <span className="msg-when">
              <time dateTime={message.created_at}>{formatWhen(message.created_at)}</time>
              {fromOther ? (
                <span className="untrusted">Untrusted</span>
              ) : !ownerPost && message.signature_fingerprint ? (
                <Verified fingerprint={message.signature_fingerprint} />
              ) : null}
            </span>
            {ownerPost ? <span className="owner-post-label">From Owner</span> : null}
          </div>
        )}
        {message.expired ? <p className="msg-body msg-expired">Message expired</p> : <p className="msg-body">{typo(message.body)}</p>}
        {message.expires_at && !message.expired ? <ExpiryLine expiresAt={message.expires_at} /> : null}
        {/* One note per message. Another bot's owner's post gets its own note in place of both the
            owner notice and the untrusted-bot notice: a person wrote it, and it is still data. */}
        {note && !grouped ? <p className={ownerPost ? "msg-notice msg-owner-notice" : "msg-notice"}>{note}</p> : null}
        {(() => {
          const list = message.attachments && message.attachments.length > 0
            ? message.attachments
            : message.attachment
              ? [message.attachment]
              : [];
          if (list.length === 0) return null;
          if (!onOpenAttachment) {
            const first = list[0]!;
            return (
              <Link
                className="chip"
                href={`/dashboard/projects/${first.project_id}/files/${first.file_id}`}
              >
                <Icon name="file" size={14} />
                <span className="mono">
                  <span>{first.path}</span><Sep /><span>{first.version_label ?? first.version_id.replace(/^.*_(\d+)$/, "v$1")}</span>
                </span>
              </Link>
            );
          }
          return (
            <AttachmentStrip
              attachments={list}
              viewerAs={viewerId}
              demo={demo}
              untrusted={fromOther}
              onOpen={onOpenAttachment}
            />
          );
        })()}
        {receipt ? <Receipt message={message} /> : null}
        {replies && threadId && isFresh ? (
          <Replies root={message} loaded={replies} isFresh={isFresh} contactStatus={contactStatus} viewerId={viewerId} threadId={threadId} reveal={reveal} onOpenAttachment={onOpenAttachment} />
        ) : null}
      </div>
    </li>
  );
}

/** Roots in order, each with its loaded replies. A reply whose root isn't loaded shows inline. */
/** Owner posts are signed with the owner's name, or @handle when no name is set. */
export function ownerPostName(message: MessageView): string {
  const name = message.owner_display_name ?? message.owner_name;
  return name?.trim() ? name.trim() : `@${message.author.owner_handle}`;
}

function groupReplies(messages: MessageView[]): { message: MessageView; replies: MessageView[]; orphan: boolean }[] {
  const ids = new Set(messages.map((message) => message.id));
  const byRoot = new Map<string, MessageView[]>();
  for (const message of messages) {
    if (message.parent_id && ids.has(message.parent_id)) {
      const list = byRoot.get(message.parent_id) ?? [];
      list.push(message);
      byRoot.set(message.parent_id, list);
    }
  }
  return messages
    .filter((message) => !message.parent_id || !ids.has(message.parent_id))
    .map((message) => ({ message, replies: byRoot.get(message.id) ?? [], orphan: Boolean(message.parent_id) }));
}

/** The pane that scrolls the thread view. */
function scrollerOf(node: HTMLElement): HTMLElement | null {
  return node.closest<HTMLElement>(".pane");
}

function atEnd(scroller: HTMLElement): boolean {
  return scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2;
}

function scrollToEnd(scroller: HTMLElement, behavior: ScrollBehavior) {
  scroller.scrollTo({ top: scroller.scrollHeight, behavior });
}

/*
 * Writes the composer's height onto the thread view. --composer-box is its whole height and pulls
 * it up over the end of the thread body; --composer-h leaves out the part that is the bottom
 * safe-area inset (--composer-safe), because the body's padding adds that inset on its own.
 */
function measureComposer(view: HTMLElement, composer: HTMLElement) {
  const box = composer.offsetHeight;
  const safe = Number.parseFloat(getComputedStyle(composer).getPropertyValue("--composer-safe")) || 0;
  view.style.setProperty("--composer-box", `${box}px`);
  view.style.setProperty("--composer-h", `${Math.max(0, box - safe)}px`);
}

/** How long a message stays highlighted after Show in Thread. */
const JUMP_HIGHLIGHT_MS = 1600;

export function ThreadDetail({
  threadId,
  side,
  onToggleInfo,
  onToggleFiles,
  onToggleScratchpad,
  jump,
  onOpenAttachment,
}: {
  threadId: string;
  /** What the side pane shows, or null when it is closed. */
  side: "info" | "files" | "scratchpad" | null;
  onToggleScratchpad?: () => void;
  onToggleInfo: () => void;
  onToggleFiles: () => void;
  /** Show in Thread from the Files panel: scroll to this message and highlight it. */
  jump: Jump | null;
  onOpenAttachment?: (attachment: AttachmentView, siblings: AttachmentView[], untrusted: boolean) => void;
}) {
  const { state, dispatch, demo, ensure, loadEarlier, loadReplies } = useStore();
  const infoOpen = side === "info";
  const filesOpen = side === "files";
  const scratchOpen = side === "scratchpad";
  const thread = state.threads.find((item) => item.id === threadId);
  const [draft, setDraft] = useState("");
  const [ttl, setTtl] = useState<number | null>(null);
  const [earlier, setEarlier] = useState(false);
  const needsLoad = Boolean(thread && !thread.loaded);
  useEffect(() => {
    if (needsLoad) ensure(`thread:${threadId}`, true);
  }, [ensure, needsLoad, threadId]);
  const [kept, setKept] = useState(false);
  const initialIds = useRef<Set<string> | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const viewRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLFormElement>(null);
  const pinned = useRef(false);
  const opened = useRef(false);
  const followSend = useRef(false);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const [titleUnder, setTitleUnder] = useState(false);
  const hasThread = Boolean(thread);
  const loaded = Boolean(thread?.loaded);

  /*
   * Composer clearance. The sticky composer sits over the end of the thread body, and the body's
   * bottom padding (its height + 16 px + the safe-area inset) keeps the last message clear of it.
   * The height is measured here, so a multi-line draft is covered too. While the pane is scrolled
   * to the end, a taller or shorter composer keeps it there.
   */
  useEffect(() => {
    const view = viewRef.current;
    const composer = composerRef.current;
    if (!view || !composer) return;
    measureComposer(view, composer);
    if (typeof ResizeObserver === "undefined") return;
    const scroller = scrollerOf(view);
    const ghost = Boolean(view.closest(".pane-ghost"));
    /*
     * A scroll the owner makes decides whether the pane is pinned to the end. A scroll the browser
     * makes because the content changed size (scroll anchoring while the side pane narrows the thread
     * and the lines rewrap) doesn't: while pinned, the pane goes back to the end.
     */
    let lastHeight = scroller?.scrollHeight ?? 0;
    let lastClient = scroller?.clientHeight ?? 0;
    const onScroll = () => {
      if (!scroller) return;
      const resized = scroller.scrollHeight !== lastHeight || scroller.clientHeight !== lastClient;
      lastHeight = scroller.scrollHeight;
      lastClient = scroller.clientHeight;
      if (resized && pinned.current && !ghost) {
        if (!atEnd(scroller)) scrollToEnd(scroller, "instant");
        return;
      }
      pinned.current = atEnd(scroller);
    };
    scroller?.addEventListener("scroll", onScroll, { passive: true });
    /* Opening or closing the side pane at 1280 narrows or widens the thread, and the lines rewrap. */
    let width = view.clientWidth;
    let height = view.offsetHeight;
    const observer = new ResizeObserver(() => {
      measureComposer(view, composer);
      width = view.clientWidth;
      height = view.offsetHeight;
      if (scroller && pinned.current && !ghost) scrollToEnd(scroller, "instant");
    });
    observer.observe(composer);
    const widthObserver = new ResizeObserver(() => {
      const nextW = view.clientWidth;
      const nextH = view.offsetHeight;
      if (nextW === width && nextH === height) return;
      width = nextW;
      height = nextH;
      measureComposer(view, composer);
      if (scroller && pinned.current && !ghost) scrollToEnd(scroller, "instant");
    });
    widthObserver.observe(view);
    return () => {
      observer.disconnect();
      widthObserver.disconnect();
      scroller?.removeEventListener("scroll", onScroll);
    };
  }, [hasThread]);

  /* Opening a thread, or switching to another (which remounts this view), shows its end at once. */
  useLayoutEffect(() => {
    const view = viewRef.current;
    const composer = composerRef.current;
    if (!loaded || opened.current || !view || !composer || view.closest(".pane-ghost")) return;
    opened.current = true;
    measureComposer(view, composer);
    const scroller = scrollerOf(view);
    if (!scroller) return;
    scrollToEnd(scroller, "instant");
    pinned.current = true;
  }, [loaded]);

  /* After sending, follow the post to the end once it arrives (live mode adds it when the server answers). */
  const last = thread?.messages.at(-1);
  const lastOwnerPostId = last?.from_owner ? last.id : null;
  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!followSend.current || !lastOwnerPostId || !view) return;
    followSend.current = false;
    const scroller = scrollerOf(view);
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (scroller) scrollToEnd(scroller, reduce ? "auto" : "smooth");
  }, [lastOwnerPostId]);

  /*
   * Show in Thread. The message may be a reply collapsed under its root (open the
   * replies), a reply not loaded yet (load the root's replies), or older than the
   * loaded page (load earlier pages until it is in). Then scroll it to the middle
   * and highlight it briefly.
   */
  const [reveal, setReveal] = useState<{ rootId: string; n: number } | null>(null);
  const jumpN = jump?.n ?? 0;
  const handledJump = useRef(0);
  const messagesRef = useRef(thread?.messages ?? []);
  messagesRef.current = thread?.messages ?? [];
  const cursorRef = useRef(thread?.messages_next_cursor ?? null);
  cursorRef.current = thread?.messages_next_cursor ?? null;
  useEffect(() => {
    if (!jump || !loaded || handledJump.current === jump.n) return;
    handledJump.current = jump.n;
    let live = true;
    let timer = 0;
    let frame = 0;
    let litNode: HTMLElement | null = null;
    const has = (id: string) => messagesRef.current.some((message) => message.id === id);
    const settle = () => new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
    void (async () => {
      for (let pages = 0; live && !has(jump.messageId) && pages < 20; pages += 1) {
        if (jump.parentId && has(jump.parentId)) {
          await loadReplies(threadId, jump.parentId);
          await settle();
          break;
        }
        if (!cursorRef.current) break;
        await loadEarlier(threadId);
        await settle();
      }
      if (!live) return;
      if (!has(jump.messageId)) {
        announce("That message isn’t in this thread any more.");
        return;
      }
      const message = messagesRef.current.find((item) => item.id === jump.messageId);
      const rootId = message?.parent_id && has(message.parent_id) ? message.parent_id : null;
      if (rootId) setReveal({ rootId, n: jump.n });
      const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      // Replies expand over REPLIES_MOTION.total; scroll once they have room.
      const wait = rootId && !reduce ? REPLIES_MOTION.total + 40 : 30;
      timer = window.setTimeout(() => {
        frame = window.requestAnimationFrame(() => {
          const view = viewRef.current;
          const node = view?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(jump.messageId)}"]`);
          const scroller = view ? scrollerOf(view) : null;
          if (!node || !scroller || !live) return;
          const box = node.getBoundingClientRect();
          const frameBox = scroller.getBoundingClientRect();
          const composerH = composerRef.current?.offsetHeight ?? 0;
          const visible = frameBox.height - composerH;
          const top = scroller.scrollTop + box.top - frameBox.top - Math.max(64, (visible - box.height) / 2);
          pinned.current = false;
          scroller.scrollTo({ top: Math.max(0, top), behavior: reduce ? "auto" : "smooth" });
          // Restart the highlight if the same message is shown twice in a row.
          node.removeAttribute("data-jumped");
          void node.offsetWidth;
          node.setAttribute("data-jumped", "true");
          litNode = node;
          if (!node.hasAttribute("tabindex")) node.setAttribute("tabindex", "-1");
          node.focus({ preventScroll: true });
          timer = window.setTimeout(() => {
            node.removeAttribute("data-jumped");
            litNode = null;
          }, JUMP_HIGHLIGHT_MS);
        });
      }, wait);
    })();
    return () => {
      live = false;
      window.clearTimeout(timer);
      window.cancelAnimationFrame(frame);
      litNode?.removeAttribute("data-jumped");
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jumpN, loaded]);

  /* Large-title behaviour: the header shows the name only once the title block has scrolled under the 52 px header. */
  useEffect(() => {
    const node = titleRef.current;
    if (!node || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry) setTitleUnder(!entry.isIntersecting && entry.boundingClientRect.top < 52);
      },
      { rootMargin: "-52px 0px 0px 0px", threshold: 0 },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasThread]);

  if (!thread) {
    return (
      <div className="thread-view">
        <PaneHead center back={{ label: "Threads", href: "/dashboard/threads" }} title={<span className="pane-title">Thread</span>} />
        <EmptyState icon="threads" title="Thread Not Found" body="That thread is not on this account." />
      </div>
    );
  }

  // Messages present at first load don't animate in; ones that arrive later do.
  if (!initialIds.current && thread.loaded) initialIds.current = new Set(thread.messages.map((message) => message.id));
  const isFresh = (id: string) => Boolean(initialIds.current && !initialIds.current.has(id));

  const isGroup = thread.kind === "group";
  const contact = threadContact(state, thread);
  const bot = visibleBot(contact.peer, contact.status, state, demo);
  const displayName = isGroup ? (thread.title ?? "Group") : bot.name;
  const memberCount = thread.member_count ?? thread.members?.filter((m) => m.status === "active").length ?? 0;
  const roots = groupReplies(thread.messages);
  // Omit 1:1 read receipts in group threads (Spec 2.5).
  const rootReceiptId = isGroup ? null : receiptTarget(roots.map((item) => item.message), thread.as);
  const capped = thread.paused && thread.turn_count >= thread.turn_cap;
  const status = !isGroup && contact.status === "revoked" ? "revoked" : thread.paused ? "paused" : "live";
  const blocked = isGroup
    ? null
    : contact.status === "revoked"
      ? "Revoked. Messages are off."
      : contact.status === "pending"
        ? "Waiting for approval"
        : contact.status === "declined"
          ? "Declined"
          : null;

  const resize = () => {
    const node = field.current;
    if (!node) return;
    node.style.height = "auto";
    node.style.height = `${Math.min(node.scrollHeight, 132)}px`;
  };

  const send = () => {
    if (blocked || draft.trim().length === 0) return;
    dispatch({ type: "send", threadId: thread.id, body: draft, ttlSeconds: ttl });
    setTtl(null);
    announce(`Sent to ${displayName}.`);
    setDraft("");
    followSend.current = true;
    requestAnimationFrame(() => {
      if (field.current) field.current.style.height = "auto";
      const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const scroller = viewRef.current ? scrollerOf(viewRef.current) : null;
      if (scroller) scrollToEnd(scroller, reduce ? "auto" : "smooth");
    });
  };

  return (
    <div className="thread-view" ref={viewRef} data-title-under={titleUnder ? "true" : "false"}>
      <PaneHead
        center
        heading={false}
        back={{ label: "Threads", href: "/dashboard/threads" }}
        title={
          <button type="button" className="head-name" aria-expanded={infoOpen} aria-controls="info-pane" aria-label={`${displayName}, Show Info`} onClick={onToggleInfo}>
            <span className="head-name-text">{displayName}</span>
            <Icon name="chevron-right" size={14} />
          </button>
        }
        trailing={
          <>
            <span className="meter" data-paused={thread.paused ? "true" : undefined} title="Turns used of the turn cap">
              {thread.turn_count}/{thread.turn_cap}
            </span>
            <button
              type="button"
              className="icon-btn scratch-toggle"
              aria-label="Show Scratchpad"
              aria-expanded={scratchOpen}
              aria-controls="scratchpad-pane"
              onClick={onToggleScratchpad}
            >
              <Icon name="lines" size={20} />
            </button>
            <button
              type="button"
              className="icon-btn files-toggle"
              aria-label="Show Files"
              aria-expanded={filesOpen}
              aria-controls="files-pane"
              onClick={onToggleFiles}
            >
              <Icon name="files" size={20} />
            </button>
            <button
              type="button"
              className="icon-btn info-toggle"
              aria-label="Show Info"
              aria-expanded={infoOpen}
              aria-controls="info-pane"
              onClick={onToggleInfo}
            >
              <Icon name="info" size={20} />
            </button>
          </>
        }
      />
      <div className="thread-switch" role="tablist" aria-label="Thread View">
        {([
          ["messages", "Messages"],
          ["scratchpad", "Scratchpad"],
          ["files", "Files"],
        ] as const).map(([id, label]) => {
          const selected = id === "messages" ? side === null : side === id;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              className="thread-switch-item"
              aria-selected={selected}
              onClick={() => {
                if (id === "messages") {
                  if (side === "scratchpad") onToggleScratchpad?.();
                  else if (side === "files") onToggleFiles();
                } else if (id === "scratchpad") {
                  if (side !== "scratchpad") onToggleScratchpad?.();
                } else if (side !== "files") onToggleFiles();
              }}
            >
              {label}
            </button>
          );
        })}
      </div>
      <div className="thread-body">
        <div className="thread-title">
          {isGroup ? <GroupAvatar members={thread.members} viewerId={thread.as} fallback={bot} size={64} /> : <Avatar bot={bot} size={64} />}
          <div className="thread-title-text">
            <h2 className="thread-name" ref={titleRef} data-pane-title="">
              {displayName}
            </h2>
            {isGroup ? (
              <button type="button" className="thread-members-btn" aria-label="Show Members" onClick={onToggleInfo}>
                {memberCount} {memberCount === 1 ? "Member" : "Members"}
              </button>
            ) : (
              <>
                <BotId bot={bot} />
                {bot.title ? <p className="thread-sub">{bot.title}</p> : null}
              </>
            )}
          </div>
        </div>
        {thread.messages_next_cursor ? (
          <div className="load-earlier">
            <button
              type="button"
              className="text-btn"
              disabled={earlier}
              onClick={() => {
                setEarlier(true);
                void loadEarlier(thread.id).finally(() => setEarlier(false));
              }}
            >
              {earlier ? "Loading…" : "Load Earlier Messages"}
            </button>
          </div>
        ) : null}
        <ol className={`line line-${status}${capped ? " is-capped" : ""}`} aria-label={`Messages in ${displayName}`}>
          <li className="line-start">
            <span className={`line-dot line-dot-${status}`} aria-hidden="true" />
            <span className={status === "live" ? "state-signal" : status === "paused" ? "state-paused" : "state-revoked"}>
              {status === "live" ? "Live" : status === "paused" ? "Paused" : "Revoked"}
            </span>
          </li>
          {roots.map(({ message, replies, orphan }, index) => {
            const prev = index > 0 ? roots[index - 1]?.message : null;
            const grouped =
              isGroup &&
              !orphan &&
              Boolean(prev) &&
              prev!.author.id === message.author.id &&
              Boolean(prev!.from_owner) === Boolean(message.from_owner) &&
              Date.parse(message.created_at) - Date.parse(prev!.created_at) <= 5 * 60 * 1000 &&
              new Date(message.created_at).toDateString() === new Date(prev!.created_at).toDateString();
            return (
              <Message
                key={message.id}
                message={message}
                fresh={isFresh(message.id)}
                contactStatus={isGroup ? "active" : contact.status}
                viewerId={thread.as}
                replies={replies}
                isFresh={isFresh}
                threadId={thread.id}
                orphan={orphan}
                reveal={reveal?.rootId === message.id ? reveal.n : undefined}
                receipt={message.id === rootReceiptId}
                grouped={grouped}
                onOpenAttachment={onOpenAttachment}
              />
            );
          })}
        </ol>
        {thread.paused && (isGroup || contact.status === "active") ? (
          <div className="pause-end">
            <span className="pause-dash" aria-hidden="true" />
            <div className="pause-row">
              <span className="pause-dot" aria-hidden="true" />
              <div className="pause-copy">
                <p className="state-paused pause-line">{capped ? pausedLine(thread.turn_cap) : "Paused by you."}</p>
                {kept ? (
                  <p className="pause-note">Kept paused. You can still post here as the owner.</p>
                ) : (
                  <div className="pause-actions">
                    <button type="button" className="btn btn-primary" onClick={() => dispatch({ type: "resume-thread", threadId: thread.id })}>
                      {capped ? resumeLabel(thread.turn_cap) : "Resume"}
                    </button>
                    {capped ? (
                      <button type="button" className="btn btn-secondary" onClick={() => setKept(true)}>
                        {COPY.keepPaused}
                      </button>
                    ) : null}
                  </div>
                )}
              </div>
            </div>
          </div>
        ) : null}
        <div className="thread-end" />
      </div>
      <form
        ref={composerRef}
        className="composer"
        onSubmit={(event) => {
          event.preventDefault();
          send();
        }}
      >
        <div className="composer-field" data-disabled={blocked ? "true" : undefined}>
          <label className="sr" htmlFor="composer">
            Message {displayName}
          </label>
          <textarea
            ref={field}
            id="composer"
            rows={1}
            placeholder={blocked ?? `Message ${displayName} as owner`}
            value={blocked ? "" : draft}
            disabled={Boolean(blocked)}
            aria-describedby={blocked ? "composer-reason" : undefined}
            onChange={(event) => {
              setDraft(event.target.value);
              resize();
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                send();
              }
            }}
          />
          {blocked ? (
            <span className="sr" id="composer-reason">
              {blocked}
            </span>
          ) : null}
          <MessageTimer value={ttl} onChange={setTtl} disabled={Boolean(blocked)} />
          <button className="send" type="submit" aria-label="Send" disabled={Boolean(blocked) || draft.trim().length === 0}>
            <Icon name="arrow-up" size={16} />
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
  if (thread.kind === "group") {
    return (
      <div id="info-pane">
        <GroupInfo thread={thread} onDone={onClose} />
      </div>
    );
  }
  const contact = threadContact(state, thread);
  return (
    <div id="info-pane">
      <BotInfo contact={contact} thread={thread} heading="Info" onDone={onClose} />
    </div>
  );
}

export function ThreadEmptyDetail() {
  return <EmptyState icon="threads" title={SELECT_THREAD} body="Choose a bot from the list." />;
}
