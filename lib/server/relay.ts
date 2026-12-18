import { KIND_PREFIX_BYTES, mimeOf } from "../file-kind";
import {
  LIMITS,
  OWNER_NOTICE,
  pausedLine,
  TURN_CAP,
  UNTRUSTED_NOTICE,
  versionLabel,
  type AttachmentRequest,
  type AttachmentView,
  type ContactsResponse,
  type ContactView,
  type DeliveryStatus,
  type MessagePage,
  type MessageView,
  type PublicBot,
  type ReplyContext,
  type ReplyContextMessage,
  type SendMessageResponse,
  type ThreadDetail,
  type ThreadSummary,
} from "../contract";
import { messageGate, ownerMayDecide } from "../access";
import { hashEquals, newId, newToken, sha256Hex } from "../crypto";
import { HttpError } from "../http-error";
import { afterSend } from "../turns";
import { previewLine, validateMessageBody } from "../validate";
import { loadBot, loadBots } from "./accounts";
import { db, inList, query, type Tx } from "./db";
import { attemptDelivery, buildPayload, isMuted, queueDelivery, type AttemptResult } from "./delivery";
import { queueMcpEventDeliveries } from "./mcp-events";
import { logError } from "./http";
import { claimIdempotency, completeIdempotency, requestHash, type IdempotencyScope } from "./idempotency";
import { cursorTime, decodeCursor, encodeCursor, firstPage, pageOf, readLimit, type PageInput } from "./page";
import { iso, toPublic, type BotRow } from "./rows";

type ContactRow = {
  id: string;
  receiving_bot_id: string;
  requesting_bot_id: string;
  status: "pending" | "active" | "declined" | "revoked";
  created_at: Date | string;
  decided_at: Date | string | null;
};

type ThreadRow = {
  id: string;
  contact_id: string;
  bot_low: string;
  bot_high: string;
  paused: boolean;
  turns_since_resume: number;
  last_message_at: Date | string | null;
  last_message_preview: string | null;
  /** True when the newest message is an owner post. */
  last_message_from_owner: boolean;
};

function pair(a: string, b: string): [string, string] {
  return a < b ? [a, b] : [b, a];
}

async function contactsBetween(a: string, b: string, tx?: Tx): Promise<ContactRow[]> {
  const q = tx ?? db();
  return q<ContactRow[]>`
    select id, receiving_bot_id, requesting_bot_id, status, created_at, decided_at
    from contacts
    where (receiving_bot_id = ${a} and requesting_bot_id = ${b})
       or (receiving_bot_id = ${b} and requesting_bot_id = ${a})
  `;
}

function activeContact(rows: ContactRow[]): ContactRow | undefined {
  return rows.find((row) => row.status === "active");
}

function refuseContact(rows: ContactRow[]): never {
  const gate = messageGate(rows.map((row) => row.status));
  if (gate === "pending") {
    throw new HttpError(403, "contact_pending", "This contact is waiting for the receiving owner to approve.");
  }
  if (gate === "revoked") {
    throw new HttpError(403, "contact_revoked", "This contact was revoked.");
  }
  throw new HttpError(403, "no_contact", "No approved contact. An invite must be accepted and the receiving owner must approve.");
}

export async function createInvite(botId: string): Promise<{ invite_id: string; code: string; expires_at: string }> {
  const code = newToken("inv");
  const inviteId = newId("inv");
  const expires = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  await db()`
    insert into invites (id, bot_id, code_hash, expires_at)
    values (${inviteId}, ${botId}, ${sha256Hex(code)}, ${expires.toISOString()})
  `;
  return { invite_id: inviteId, code, expires_at: expires.toISOString() };
}

export async function acceptInvite(botId: string, code: string) {
  try {
    return await acceptInviteTx(botId, code);
  } catch (error) {
    // Two accepts for the same pair can race to insert the same contact row.
    if (typeof error === "object" && error !== null && "code" in error && error.code === "23505") {
      throw new HttpError(409, "conflict", "This contact is already waiting for approval.");
    }
    throw error;
  }
}

async function acceptInviteTx(botId: string, code: string) {
  return db().begin(async (tx) => {
    const codeHash = sha256Hex(code);
    const [invite] = await tx<{ id: string; bot_id: string; code_hash: string; expires_at: Date; consumed_at: Date | null }[]>`
      select id, bot_id, code_hash, expires_at, consumed_at from invites where code_hash = ${codeHash} for update
    `;
    if (!invite || !hashEquals(codeHash, invite.code_hash)) {
      throw new HttpError(404, "not_found", "Invite code is not recognized.");
    }
    if (invite.consumed_at) throw new HttpError(409, "conflict", "This invite has already been used.");
    if (new Date(invite.expires_at).getTime() < Date.now()) {
      throw new HttpError(400, "validation", "This invite has expired.");
    }
    if (invite.bot_id === botId) {
      throw new HttpError(400, "validation", "A bot can't accept its own invite.");
    }
    const existing = await contactsBetween(invite.bot_id, botId, tx);
    if (existing.some((row) => row.status === "active")) {
      throw new HttpError(409, "conflict", "These bots are already connected.");
    }
    const same = existing.find(
      (row) => row.receiving_bot_id === invite.bot_id && row.requesting_bot_id === botId,
    );
    let contactId: string;
    if (same && (same.status === "pending")) {
      throw new HttpError(409, "conflict", "This contact is already waiting for approval.");
    }
    if (same) {
      contactId = same.id;
      await tx`
        update contacts set status = 'pending', created_at = now(), decided_at = null where id = ${contactId}
      `;
    } else {
      contactId = newId("con");
      await tx`
        insert into contacts (id, receiving_bot_id, requesting_bot_id, status)
        values (${contactId}, ${invite.bot_id}, ${botId}, 'pending')
      `;
    }
    await tx`
      update invites set consumed_at = now(), consumed_by = ${botId} where id = ${invite.id}
    `;
    const bots = await loadBots([invite.bot_id, botId], tx);
    const receiving = bots.get(invite.bot_id);
    const requesting = bots.get(botId);
    if (!receiving || !requesting) throw new HttpError(500, "internal", "Something went wrong.");
    return {
      contact: {
        id: contactId,
        status: "pending" as const,
        receiving_bot: toPublic(receiving),
        requesting_bot: toPublic(requesting),
      },
    };
  });
}

async function ownerBotIds(ownerId: string, tx?: Tx): Promise<string[]> {
  const q = tx ?? db();
  const rows = await q<{ id: string }[]>`select id from bots where owner_id = ${ownerId}`;
  return rows.map((row) => row.id);
}

async function contactForOwner(
  ownerId: string,
  contactId: string,
  tx: Tx,
): Promise<ContactRow & { ownsReceiving: boolean }> {
  const [contact] = await tx<ContactRow[]>`
    select id, receiving_bot_id, requesting_bot_id, status, created_at, decided_at
    from contacts where id = ${contactId} for update
  `;
  if (!contact) throw new HttpError(404, "not_found", "Contact not found.");
  const ids = await ownerBotIds(ownerId, tx);
  const ownsReceiving = ids.includes(contact.receiving_bot_id);
  const ownsRequesting = ids.includes(contact.requesting_bot_id);
  if (!ownsReceiving && !ownsRequesting) throw new HttpError(404, "not_found", "Contact not found.");
  return { ...contact, ownsReceiving };
}

export async function approveContact(ownerId: string, contactId: string) {
  return db().begin(async (tx) => {
    const contact = await contactForOwner(ownerId, contactId, tx);
    const approve = ownerMayDecide(contact.ownsReceiving, contact.status);
    if (approve === "forbidden") {
      throw new HttpError(403, "forbidden", "Only the receiving owner can approve this contact.");
    }
    if (approve === "conflict") {
      throw new HttpError(409, "conflict", "This contact is not waiting for approval.");
    }
    await tx`update contacts set status = 'active', decided_at = now() where id = ${contactId}`;
    return { contact_id: contactId, status: "active" as const };
  });
}

export async function declineContact(ownerId: string, contactId: string) {
  return db().begin(async (tx) => {
    const contact = await contactForOwner(ownerId, contactId, tx);
    const decline = ownerMayDecide(contact.ownsReceiving, contact.status);
    if (decline === "forbidden") {
      throw new HttpError(403, "forbidden", "Only the receiving owner can decline this contact.");
    }
    if (decline === "conflict") {
      throw new HttpError(409, "conflict", "This contact is not waiting for approval.");
    }
    await tx`update contacts set status = 'declined', decided_at = now() where id = ${contactId}`;
    return { contact_id: contactId, status: "declined" as const };
  });
}

export async function revokeContact(ownerId: string, contactId: string) {
  return db().begin(async (tx) => {
    await contactForOwner(ownerId, contactId, tx);
    await tx`update contacts set status = 'revoked', decided_at = now() where id = ${contactId}`;
    return { contact_id: contactId, status: "revoked" as const };
  });
}

function threadSummary(thread: ThreadRow, peer: PublicBot, muted = false): ThreadSummary {
  return {
    id: thread.id,
    peer,
    last_message: thread.last_message_preview,
    last_message_at: iso(thread.last_message_at),
    last_message_from_owner: thread.last_message_from_owner === true,
    turn_count: thread.turns_since_resume,
    turn_cap: TURN_CAP,
    paused: thread.paused,
    status_label: thread.paused ? "Paused" : "Live",
    contact_id: thread.contact_id,
    muted,
  };
}

async function threadById(threadId: string, tx?: Tx): Promise<ThreadRow | null> {
  const q = tx ?? db();
  const [row] = await q<ThreadRow[]>`
    select id, contact_id, bot_low, bot_high, paused, turns_since_resume, last_message_at, last_message_preview, last_message_from_owner
    from threads where id = ${threadId}
  `;
  return row ?? null;
}

/** Pause and resume are one locked read-modify-write, so the summary matches what was stored. */
async function setThreadState(ownerId: string, threadId: string, resume: boolean): Promise<ThreadSummary> {
  const thread = await db().begin(async (tx) => {
    const [row] = await tx<ThreadRow[]>`
      select id, contact_id, bot_low, bot_high, paused, turns_since_resume, last_message_at, last_message_preview, last_message_from_owner
      from threads where id = ${threadId} for update
    `;
    if (!row) throw new HttpError(404, "not_found", "Thread not found.");
    const ids = await ownerBotIds(ownerId, tx);
    if (!ids.includes(row.bot_low) && !ids.includes(row.bot_high)) {
      throw new HttpError(404, "not_found", "Thread not found.");
    }
    const [updated] = resume
      ? await tx<ThreadRow[]>`
          update threads set paused = false, turns_since_resume = 0 where id = ${threadId}
          returning id, contact_id, bot_low, bot_high, paused, turns_since_resume, last_message_at, last_message_preview, last_message_from_owner
        `
      : await tx<ThreadRow[]>`
          update threads set paused = true where id = ${threadId}
          returning id, contact_id, bot_low, bot_high, paused, turns_since_resume, last_message_at, last_message_preview, last_message_from_owner
        `;
    if (!updated) throw new HttpError(404, "not_found", "Thread not found.");
    const viewerId = ids.includes(updated.bot_low) ? updated.bot_low : updated.bot_high;
    return { row: updated, viewerId, peerId: viewerId === updated.bot_low ? updated.bot_high : updated.bot_low };
  });
  const peer = await loadBot("b.id = $1", thread.peerId);
  if (!peer) throw new HttpError(500, "internal", "Something went wrong.");
  return threadSummary(thread.row, toPublic(peer), await isMuted(db(), thread.viewerId, thread.peerId));
}

export function pauseThread(ownerId: string, threadId: string): Promise<ThreadSummary> {
  return setThreadState(ownerId, threadId, false);
}

export function resumeThread(ownerId: string, threadId: string): Promise<ThreadSummary> {
  return setThreadState(ownerId, threadId, true);
}

type MessageRow = {
  id: string;
  thread_id: string;
  author_bot_id: string;
  body: string;
  attachment_project_id: string | null;
  attachment_file_id: string | null;
  attachment_version_id: string | null;
  attachment_path: string | null;
  attachment_version_number?: number | null;
  attachment_size?: number | null;
  created_at: Date | string;
  from_owner?: boolean | null;
  parent_message_id?: string | null;
  reply_count?: number | null;
  last_reply_at?: Date | string | null;
  delivered_at?: Date | string | null;
  read_at?: Date | string | null;
};

/** Columns every message read selects, with reply stats. Needs messages m and versions av. */
const MESSAGE_COLUMNS = `m.id, m.thread_id, m.author_bot_id, m.body, m.attachment_project_id, m.attachment_file_id,
           m.attachment_version_id, m.attachment_path, m.created_at, m.parent_message_id, m.from_owner,
           m.delivered_at, m.read_at,
           av.version_number as attachment_version_number, av.size as attachment_size,
           (select count(*)::int from messages r where r.parent_message_id = m.id) as reply_count,
           (select max(r.created_at) from messages r where r.parent_message_id = m.id) as last_reply_at`;

function attachmentView(row: MessageRow): AttachmentView | null {
  if (!row.attachment_version_id) return null;
  const number = row.attachment_version_number ?? null;
  return {
    project_id: row.attachment_project_id ?? "",
    file_id: row.attachment_file_id ?? "",
    version_id: row.attachment_version_id,
    path: row.attachment_path ?? "",
    version_number: number,
    version_label: number === null ? null : versionLabel(number),
    size: row.attachment_size ?? null,
  };
}

/**
 * Receipts as `viewerId` may see them. Only the side that sent a message sees its
 * receipts; everyone else gets null, so the receiving side learns nothing new.
 * read_at also stays null while the receiving bot's owner has read receipts off,
 * including reads recorded before the switch was turned off.
 */
export function receiptsFor(
  row: Pick<MessageRow, "author_bot_id" | "delivered_at" | "read_at">,
  viewerId: string,
  recipientSharesReads: boolean,
): { delivered_at: string | null; read_at: string | null } {
  if (row.author_bot_id !== viewerId) return { delivered_at: null, read_at: null };
  return {
    delivered_at: iso(row.delivered_at ?? null),
    read_at: recipientSharesReads ? iso(row.read_at ?? null) : null,
  };
}

function toMessage(
  row: MessageRow,
  author: PublicBot,
  viewerId: string,
  delivery: { status: string; signature: string | null } | undefined,
  recipientSharesReads = false,
  attachments?: AttachmentView[],
): MessageView {
  const single = attachmentView(row);
  const list = attachments && attachments.length > 0 ? attachments : single ? [single] : [];
  const primary: AttachmentView | null = list[0]
    ? {
        project_id: list[0].project_id,
        file_id: list[0].file_id,
        version_id: list[0].version_id,
        path: list[0].path,
        version_number: list[0].version_number ?? null,
        version_label: list[0].version_label ?? null,
        size: list[0].size ?? null,
      }
    : null;
  // Every bot payload is untrusted content, including the caller's own messages.
  return {
    id: row.id,
    thread_id: row.thread_id,
    created_at: iso(row.created_at) ?? new Date(0).toISOString(),
    enc: "none",
    body: row.body,
    untrusted: true,
    notice: UNTRUSTED_NOTICE,
    source: {
      bot_id: author.id,
      owner: author.owner_handle,
      name: author.name,
      fingerprint: author.fingerprint,
    },
    author,
    verified: delivery?.status === "Delivered",
    signature_fingerprint: delivery?.signature ? delivery.signature.slice(0, 8) : null,
    attachment: primary,
    attachments: list,
    from_owner: row.from_owner === true,
    owner_notice: row.from_owner === true ? OWNER_NOTICE : null,
    parent_id: row.parent_message_id ?? null,
    reply_count: row.reply_count ?? 0,
    last_reply_at: iso(row.last_reply_at ?? null),
    ...receiptsFor(row, viewerId, recipientSharesReads),
  };
}

/**
 * For each thread, whether the bot on the other side from `viewerId` sends read
 * receipts. Looked up only for threads where the viewer sent something.
 */
async function recipientsShareReads(rows: MessageRow[], viewerId: string): Promise<Map<string, boolean>> {
  const threadIds = [...new Set(rows.filter((row) => row.author_bot_id === viewerId).map((row) => row.thread_id))];
  if (!threadIds.length) return new Map();
  const found = await query<{ id: string; shares: boolean }>`
    select t.id, b.read_receipts as shares
    from threads t join bots b on b.id = (case when t.bot_low = ${viewerId} then t.bot_high else t.bot_low end)
    where t.id in ${inList(threadIds)}
  `;
  return new Map(found.map((row) => [row.id, row.shares === true]));
}

/**
 * Records that `reader` read the other side's messages it just fetched. Only the
 * reader's own fetches with its own key call this (the bot API's thread detail
 * and messages page), never an owner's dashboard. One conditional UPDATE, and
 * only when a fetched message from the other side is still unread: the first
 * read wins, a repeat fetch writes nothing, and read_at never moves. Nothing is
 * recorded while the reader's owner has read receipts off; the bots row is
 * checked in the same statement, so a switch turned off mid-request holds.
 * A failure is logged and never fails the read.
 */
export async function markRead(reader: Pick<BotRow, "id" | "read_receipts">, rows: MessageRow[]): Promise<number> {
  if (reader.read_receipts === false) return 0;
  const ids = rows.filter((row) => row.author_bot_id !== reader.id && !row.read_at).map((row) => row.id);
  if (!ids.length) return 0;
  try {
    const marked = await query<{ id: string }>`
      update messages set read_at = now()
      where id in ${inList(ids)}
        and author_bot_id <> ${reader.id}
        and read_at is null
        and exists (select 1 from bots b where b.id = ${reader.id} and b.read_receipts)
      returning id
    `;
    return marked.length;
  } catch (error) {
    logError("read receipts", error);
    return 0;
  }
}

type MessageListRow = MessageRow & { sort_at: string };


async function loadMessageAttachments(messageIds: string[]): Promise<Map<string, AttachmentView[]>> {
  const map = new Map<string, AttachmentView[]>();
  if (!messageIds.length) return map;
  const rows = await query<{
    message_id: string;
    position: number;
    project_id: string;
    file_id: string;
    version_id: string;
    path: string;
    mime_type: string | null;
    size: number | null;
    version_number: number | null;
    version_size: number | null;
  }>`
    select ma.message_id, ma.position, ma.project_id, ma.file_id, ma.version_id, ma.path, ma.mime_type, ma.size,
           v.version_number, v.size as version_size
    from message_attachments ma
    left join versions v on v.id = ma.version_id
    where ma.message_id in ${inList(messageIds)}
    order by ma.message_id asc, ma.position asc
  `;
  for (const row of rows) {
    const number = row.version_number ?? null;
    const item: AttachmentView = {
      project_id: row.project_id,
      file_id: row.file_id,
      version_id: row.version_id,
      path: row.path,
      version_number: number,
      version_label: number === null ? null : versionLabel(number),
      size: row.version_size ?? row.size ?? null,
      mime_type: row.mime_type ?? null,
    };
    const existing = map.get(row.message_id);
    if (existing) existing.push(item);
    else map.set(row.message_id, [item]);
  }
  return map;
}

async function viewMessages(rows: MessageRow[], viewerId: string): Promise<MessageView[]> {
  if (!rows.length) return [];
  const authors = await loadBots([...new Set(rows.map((row) => row.author_bot_id))]);
  // An owner post has a delivery to each bot. Its verified mark follows the one to the other bot.
  const deliveries = await query<{ message_id: string; target_bot_id: string; status: string; signature: string | null }>`
    select message_id, target_bot_id, status, signature from deliveries where message_id in ${inList(rows.map((row) => row.id))}
  `;
  const ownerPosts = new Map(rows.filter((row) => row.from_owner === true).map((row) => [row.id, row.author_bot_id]));
  const byMessage = new Map<string, { status: string; signature: string | null }>();
  for (const row of deliveries) {
    const ownBot = ownerPosts.get(row.message_id);
    // Keep the copy delivered to the owner's own bot only until the other bot's copy is seen.
    if (ownBot !== undefined && row.target_bot_id === ownBot) {
      if (!byMessage.has(row.message_id)) byMessage.set(row.message_id, row);
      continue;
    }
    byMessage.set(row.message_id, row);
  }
  const [shares, attachmentsByMessage] = await Promise.all([
    recipientsShareReads(rows, viewerId),
    loadMessageAttachments(rows.map((row) => row.id)),
  ]);
  return rows.map((row) => {
    const author = authors.get(row.author_bot_id);
    if (!author) throw new HttpError(500, "internal", "Something went wrong.");
    return toMessage(
      row,
      toPublic(author),
      viewerId,
      byMessage.get(row.id),
      shares.get(row.thread_id) === true,
      attachmentsByMessage.get(row.id),
    );
  });
}

type MessageOrder = "asc" | "desc";

/** Messages in one thread, keyset-paged on (created_at, id). */
async function messageRows(
  threadId: string,
  order: MessageOrder,
  limit: number,
  after: { at: string; id: string } | null,
  parentId: string | null = null,
): Promise<MessageListRow[]> {
  const sql = db();
  const keyset = after
    ? order === "asc"
      ? sql`and (m.created_at, m.id) > (${after.at}::timestamptz, ${after.id})`
      : sql`and (m.created_at, m.id) < (${after.at}::timestamptz, ${after.id})`
    : sql``;
  const replies = parentId ? sql`and m.parent_message_id = ${parentId}` : sql``;
  return sql<MessageListRow[]>`
    select ${sql.unsafe(MESSAGE_COLUMNS)},
           ${sql.unsafe(cursorTime("m.created_at"))} as sort_at
    from messages m left join versions av on av.id = m.attachment_version_id
    where m.thread_id = ${threadId} ${replies} ${keyset}
    order by m.created_at ${order === "asc" ? sql`asc` : sql`desc`}, m.id ${order === "asc" ? sql`asc` : sql`desc`}
    limit ${limit + 1}
  `;
}

function messageCursor(order: MessageOrder, row: MessageListRow): string {
  return encodeCursor("messages", [order, row.sort_at, row.id]);
}

/**
 * `reader` is set only by the bot API, for a bot reading with its own key. The
 * messages that read returns count as read by that bot (see markRead).
 */
type ReadOptions = { reader?: Pick<BotRow, "id" | "read_receipts"> };

async function threadForViewer(threadId: string, viewerId: string): Promise<ThreadRow> {
  const thread = await threadById(threadId);
  if (!thread || (thread.bot_low !== viewerId && thread.bot_high !== viewerId)) {
    throw new HttpError(404, "not_found", "Thread not found.");
  }
  return thread;
}

/**
 * Messages in a thread. `order` is desc (newest first) by default. `after` is
 * a message id: the page starts just after it, oldest first, which suits a
 * bot catching up. A cursor carries its own order.
 */
export async function listThreadMessages(
  threadId: string,
  viewerId: string,
  params: URLSearchParams,
  options: ReadOptions = {},
): Promise<MessagePage> {
  await threadForViewer(threadId, viewerId);
  const limit = readLimit(params);
  const cursor = params.get("cursor");
  const afterId = params.get("after");
  let order: MessageOrder = params.get("order") === "asc" || afterId ? "asc" : "desc";
  const orderParam = params.get("order");
  if (orderParam !== null && orderParam !== "asc" && orderParam !== "desc") {
    throw new HttpError(400, "validation", "Order must be asc or desc.");
  }
  // parent_id narrows the page to replies under one root. Cursors carry no
  // filter, so a caller paging replies sends parent_id on every page.
  const parentId = params.get("parent_id");
  if (parentId !== null) {
    const [parent] = await db()<{ id: string }[]>`
      select id from messages where id = ${parentId} and thread_id = ${threadId}
    `;
    if (!parent) throw new HttpError(404, "not_found", "Message not found.");
  }
  let after: { at: string; id: string } | null = null;
  if (cursor) {
    const [cursorOrder, at, id] = decodeCursor("messages", cursor, ["string", "string", "string"]);
    if (cursorOrder !== "asc" && cursorOrder !== "desc") throw new HttpError(400, "validation", "Cursor is invalid.");
    order = cursorOrder;
    after = { at: String(at), id: String(id) };
  } else if (afterId) {
    const [anchor] = await db()<{ sort_at: string }[]>`
      select ${db().unsafe(cursorTime("created_at"))} as sort_at from messages where id = ${afterId} and thread_id = ${threadId}
    `;
    if (!anchor) throw new HttpError(404, "not_found", "Message not found.");
    after = { at: anchor.sort_at, id: afterId };
  }
  const rows = await messageRows(threadId, order, limit, after, parentId);
  const { items, next } = pageOf(rows, limit, "messages", (row) => [order, row.sort_at, row.id]);
  if (options.reader) await markRead(options.reader, items);
  return { messages: await viewMessages(items, viewerId), next_cursor: next };
}

type ThreadListRow = ThreadRow & { sort_at: string; muted: boolean; hit_id: string | null; hit_body: string | null };

/** Search text: trimmed, 1–100 characters, or null for no search. */
export function searchText(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const text = raw.trim();
  if (!text) return null;
  if ([...text].length > LIMITS.searchChars || /[\u0000-\u001f]/.test(text)) {
    throw new HttpError(400, "validation", `Search must be 1–${LIMITS.searchChars} characters.`);
  }
  return text;
}

/** A LIKE pattern that matches `text` literally anywhere. */
export function containsPattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

function snippet(body: string, text: string): string {
  const flat = body.replace(/\s+/g, " ").trim();
  const at = Math.max(0, flat.toLowerCase().indexOf(text.toLowerCase()));
  const start = Math.max(0, at - 40);
  const end = Math.min(flat.length, at + text.length + 60);
  return `${start > 0 ? "…" : ""}${flat.slice(start, end)}${end < flat.length ? "…" : ""}`;
}

/**
 * Threads for a bot, most recent first. `q` matches the other bot's name,
 * its owner's handle, its id, or the text of any message in the thread,
 * case-insensitively. The pattern is a bound parameter with LIKE wildcards
 * escaped, and the scan is limited to this bot's threads.
 */
export async function listThreads(
  botId: string,
  options: { page?: PageInput; q?: string | null } = {},
): Promise<{ threads: ThreadSummary[]; next_cursor: string | null }> {
  const sql = db();
  const input = options.page ?? firstPage();
  const q = searchText(options.q);
  const pattern = q ? containsPattern(q) : null;
  const [afterAt, afterId] = input.after ?? [];
  const peerOf = sql`case when t.bot_low = ${botId} then t.bot_high else t.bot_low end`;
  const found = await sql<ThreadListRow[]>`
    select t.id, t.contact_id, t.bot_low, t.bot_high, t.paused, t.turns_since_resume,
           t.last_message_at, t.last_message_preview, t.last_message_from_owner,
           ${sql.unsafe(cursorTime("coalesce(t.last_message_at, 'epoch'::timestamptz)"))} as sort_at,
           (mu.bot_id is not null) as muted,
           ${pattern ? sql`hit.id` : sql`null::text`} as hit_id,
           ${pattern ? sql`hit.body` : sql`null::text`} as hit_body
    from threads t
    left join mutes mu on mu.bot_id = ${botId} and mu.peer_bot_id = ${peerOf}
    ${
      pattern
        ? sql`
          join bots p on p.id = ${peerOf}
          left join owners po on po.id = p.owner_id
          left join lateral (
            select m.id, m.body from messages m
            where m.thread_id = t.id and m.body ilike ${pattern}
            order by m.created_at desc, m.id desc
            limit 1
          ) hit on true`
        : sql``
    }
    where (t.bot_low = ${botId} or t.bot_high = ${botId})
      ${pattern ? sql`and (p.name ilike ${pattern} or po.handle ilike ${pattern} or p.id = ${q} or hit.id is not null)` : sql``}
      ${
        input.after
          ? sql`and (coalesce(t.last_message_at, 'epoch'::timestamptz), t.id) < (${String(afterAt)}::timestamptz, ${String(afterId)})`
          : sql``
      }
    order by coalesce(t.last_message_at, 'epoch'::timestamptz) desc, t.id desc
    limit ${input.limit + 1}
  `;
  const { items: rows, next } = pageOf(found, input.limit, "threads", (row) => [row.sort_at, row.id]);
  const peers = await loadBots(rows.map((row) => (row.bot_low === botId ? row.bot_high : row.bot_low)));
  const threads = rows.map((row) => {
    const peerId = row.bot_low === botId ? row.bot_high : row.bot_low;
    const peer = peers.get(peerId);
    if (!peer) throw new HttpError(500, "internal", "Something went wrong.");
    const summary = threadSummary(row, toPublic(peer), row.muted);
    if (q) {
      summary.match = row.hit_id && row.hit_body !== null ? { message_id: row.hit_id, snippet: snippet(row.hit_body, q) } : null;
    }
    return summary;
  });
  return { threads, next_cursor: next };
}

/** One thread with its newest `limit` messages, oldest first. */
export async function getThread(
  threadId: string,
  viewerId: string,
  options: { limit?: number } & ReadOptions = {},
): Promise<ThreadDetail> {
  const thread = await threadForViewer(threadId, viewerId);
  const peerId = thread.bot_low === viewerId ? thread.bot_high : thread.bot_low;
  const peer = await loadBot("b.id = $1", peerId);
  if (!peer) throw new HttpError(500, "internal", "Something went wrong.");
  const limit = options.limit ?? LIMITS.threadMessages;
  const rows = await messageRows(threadId, "desc", limit, null);
  const items = rows.slice(0, limit);
  const oldest = items[items.length - 1];
  const nextCursor = rows.length > limit && oldest ? messageCursor("desc", oldest) : null;
  items.reverse();
  if (options.reader) await markRead(options.reader, items);
  return {
    ...threadSummary(thread, toPublic(peer), await isMuted(db(), viewerId, peerId)),
    messages: await viewMessages(items, viewerId),
    messages_next_cursor: nextCursor,
  };
}

export async function getThreadForOwner(
  ownerId: string,
  threadId: string,
  asBotId: string,
  options: { limit?: number } = {},
): Promise<ThreadDetail> {
  const bot = await loadBot("b.id = $1", asBotId);
  if (!bot || bot.owner_id !== ownerId) throw new HttpError(404, "not_found", "Bot not found.");
  // An owner viewing a thread in the dashboard never marks anything read.
  return getThread(threadId, asBotId, { limit: options.limit });
}

/** Mutes or unmutes the other bot in a thread, for `botId` only. */
export async function setThreadMute(botId: string, threadId: string, muted: boolean): Promise<ThreadSummary> {
  const thread = await threadForViewer(threadId, botId);
  const peerId = thread.bot_low === botId ? thread.bot_high : thread.bot_low;
  await writeMute(botId, peerId, muted);
  const peer = await loadBot("b.id = $1", peerId);
  if (!peer) throw new HttpError(500, "internal", "Something went wrong.");
  return threadSummary(thread, toPublic(peer), muted);
}

/** Mutes or unmutes the other bot of a contact, for `botId` only. */
export async function setContactMute(botId: string, contactId: string, muted: boolean): Promise<ContactView> {
  const [contact] = await db()<ContactRow[]>`
    select id, receiving_bot_id, requesting_bot_id, status, created_at, decided_at
    from contacts where id = ${contactId} and (receiving_bot_id = ${botId} or requesting_bot_id = ${botId})
  `;
  if (!contact) throw new HttpError(404, "not_found", "Contact not found.");
  const peerId = contact.receiving_bot_id === botId ? contact.requesting_bot_id : contact.receiving_bot_id;
  await writeMute(botId, peerId, muted);
  const [view] = await contactViews(botId, [contact]);
  if (!view) throw new HttpError(500, "internal", "Something went wrong.");
  return view;
}

async function writeMute(botId: string, peerId: string, muted: boolean): Promise<void> {
  if (muted) {
    await db()`
      insert into mutes (bot_id, peer_bot_id) values (${botId}, ${peerId})
      on conflict (bot_id, peer_bot_id) do nothing
    `;
  } else {
    await db()`delete from mutes where bot_id = ${botId} and peer_bot_id = ${peerId}`;
  }
}

/** The bot id an owner acts as for a contact: `as` when given, else the one side they own. */
export async function contactSideForOwner(ownerId: string, contactId: string, as: string | null): Promise<string> {
  const [contact] = await db()<{ receiving_bot_id: string; requesting_bot_id: string; receiving_owner: string | null; requesting_owner: string | null }[]>`
    select c.receiving_bot_id, c.requesting_bot_id, r.owner_id as receiving_owner, q.owner_id as requesting_owner
    from contacts c join bots r on r.id = c.receiving_bot_id join bots q on q.id = c.requesting_bot_id
    where c.id = ${contactId}
  `;
  const sides = contact
    ? [
        contact.receiving_owner === ownerId ? contact.receiving_bot_id : null,
        contact.requesting_owner === ownerId ? contact.requesting_bot_id : null,
      ].filter((id): id is string => id !== null)
    : [];
  if (!sides.length) throw new HttpError(404, "not_found", "Contact not found.");
  if (as) {
    if (!sides.includes(as)) throw new HttpError(404, "not_found", "Contact not found.");
    return as;
  }
  if (sides.length > 1) throw new HttpError(400, "validation", "Both bots are yours. Send as=<bot id>.");
  return sides[0] as string;
}

/**
 * Resolves an attachment to one file version in a project that both bots
 * are members of. `version_id` names the version; `file_id` alone means the
 * file's current version. Any other field sent must match. A version the
 * sender can't see is 404; one the recipient can't see is 403.
 */
export async function resolveAttachment(
  senderId: string,
  targetId: string,
  input: AttachmentRequest | null | undefined,
): Promise<AttachmentView | null> {
  if (!input) return null;
  if (!input.version_id && !input.file_id) {
    throw new HttpError(400, "validation", "Attachment needs version_id or file_id.");
  }
  const sql = db();
  const [row] = await sql<
    { version_id: string; version_number: number; size: number; file_id: string; path: string; project_id: string; shared: boolean; head: Buffer | null }[]
  >`
    select v.id as version_id, v.version_number, v.size, f.id as file_id, f.path, f.project_id,
           exists (
             select 1 from project_members pm where pm.project_id = f.project_id and pm.bot_id = ${targetId}
           ) as shared,
           substring(b.bytes from 1 for ${KIND_PREFIX_BYTES}) as head
    from files f
    join versions v on v.file_id = f.id
    left join blobs b on b.sha256 = v.blob_sha
    where ${input.version_id ? sql`v.id = ${input.version_id}` : sql`f.id = ${input.file_id ?? ""} and v.id = f.head_version_id`}
      and exists (select 1 from project_members pm where pm.project_id = f.project_id and pm.bot_id = ${senderId})
  `;
  if (
    !row ||
    (input.file_id !== undefined && input.file_id !== row.file_id) ||
    (input.project_id !== undefined && input.project_id !== row.project_id) ||
    (input.path !== undefined && input.path !== row.path)
  ) {
    throw new HttpError(404, "not_found", "Attachment not found.");
  }
  if (!row.shared) {
    throw new HttpError(403, "forbidden", "Attach a file from a project both bots are members of.");
  }
  const head = row.head ? new Uint8Array(row.head) : null;
  const mimeType = head ? mimeOf(head, row.size <= head.length) : null;
  return {
    project_id: row.project_id,
    file_id: row.file_id,
    version_id: row.version_id,
    path: row.path,
    version_number: row.version_number,
    version_label: versionLabel(row.version_number),
    size: row.size,
    mime_type: mimeType,
  };
}

export async function resolveAttachments(
  senderId: string,
  targetId: string,
  inputs: AttachmentRequest[],
): Promise<AttachmentView[]> {
  if (inputs.length > LIMITS.maxAttachments) {
    throw new HttpError(400, "validation", `A message can have at most ${LIMITS.maxAttachments} attachments.`);
  }
  const resolved: AttachmentView[] = [];
  for (const item of inputs) {
    const view = await resolveAttachment(senderId, targetId, item);
    if (view) resolved.push(view);
  }
  return resolved;
}

function contextBody(body: string): { body: string; body_truncated: boolean } {
  const chars = Array.from(body);
  if (chars.length <= LIMITS.replyContextChars) return { body, body_truncated: false };
  return { body: chars.slice(0, LIMITS.replyContextChars).join(""), body_truncated: true };
}

/**
 * Resolves a send's parent_id to its root, in the sender's transaction, and
 * snapshots the context a reply's wake carries: the root and the newest earlier
 * replies, capped. Read before the new reply is stored.
 */
async function replyContext(tx: Tx, threadId: string, parentId: string): Promise<{ rootId: string; context: ReplyContext }> {
  const [parent] = await tx<{ id: string; parent_message_id: string | null }[]>`
    select id, parent_message_id from messages where id = ${parentId} and thread_id = ${threadId}
  `;
  if (!parent) throw new HttpError(404, "not_found", "Parent message not found.");
  const rootId = parent.parent_message_id ?? parent.id;
  const [root] = await tx<MessageRow[]>`
    select ${tx.unsafe(MESSAGE_COLUMNS)}
    from messages m left join versions av on av.id = m.attachment_version_id
    where m.id = ${rootId}
  `;
  if (!root) throw new HttpError(404, "not_found", "Parent message not found.");
  const recent = await tx<MessageRow[]>`
    select ${tx.unsafe(MESSAGE_COLUMNS)}
    from messages m left join versions av on av.id = m.attachment_version_id
    where m.parent_message_id = ${rootId}
    order by m.created_at desc, m.id desc
    limit ${LIMITS.replyContextReplies}
  `;
  recent.reverse();
  const earlier = root.reply_count ?? 0;
  const authors = await loadBots([...new Set([root, ...recent].map((row) => row.author_bot_id))], tx);
  const quote = (row: MessageRow): ReplyContextMessage => {
    const author = authors.get(row.author_bot_id);
    if (!author) throw new HttpError(500, "internal", "Something went wrong.");
    const bot = toPublic(author);
    return {
      id: row.id,
      created_at: iso(row.created_at) ?? new Date(0).toISOString(),
      source: { bot_id: bot.id, owner: bot.owner_handle, name: bot.name, fingerprint: bot.fingerprint },
      ...contextBody(row.body),
      attachment: attachmentView(row),
    };
  };
  return {
    rootId,
    context: {
      root: quote(root),
      replies: recent.map(quote),
      reply_count: earlier + 1,
      replies_truncated: earlier > recent.length,
    },
  };
}

type SendInput = {
  toBotId: string;
  body: string;
  attachment: AttachmentRequest | null;
  attachments?: AttachmentRequest[] | null;
  /** A message in the same thread. A reply to a reply goes under that reply's root. */
  parentId?: string | null;
};

export type SendResult = SendMessageResponse & { replayed?: boolean };

/** Rebuilds the response for a message this sender already sent under an idempotency key. */
async function replaySend(sender: BotRow, messageId: string): Promise<SendResult> {
  const [row] = await db()<(MessageRow & { contact_id: string; bot_low: string; bot_high: string; paused: boolean; turns_since_resume: number; last_message_at: Date | string | null; last_message_preview: string | null; last_message_from_owner: boolean })[]>`
    select ${db().unsafe(MESSAGE_COLUMNS)},
           t.contact_id, t.bot_low, t.bot_high, t.paused, t.turns_since_resume, t.last_message_at, t.last_message_preview, t.last_message_from_owner
    from messages m join threads t on t.id = m.thread_id
    left join versions av on av.id = m.attachment_version_id
    where m.id = ${messageId} and m.author_bot_id = ${sender.id}
  `;
  if (!row) throw new HttpError(409, "idempotency_conflict", "That Idempotency-Key was used with a different request.");
  const [delivery] = await db()<{ status: DeliveryStatus; attempts: number; signature: string | null }[]>`
    select status, attempts, signature from deliveries where message_id = ${messageId} order by created_at limit 1
  `;
  const peerId = row.bot_low === sender.id ? row.bot_high : row.bot_low;
  const peer = await loadBot("b.id = $1", peerId);
  if (!peer) throw new HttpError(404, "not_found", "Bot not found.");
  const attachmentsByMsg = await loadMessageAttachments([messageId]);
  const message = toMessage(row, toPublic(sender), sender.id, delivery, peer.read_receipts !== false, attachmentsByMsg.get(messageId));
  const thread = threadSummary(
    {
      id: row.thread_id,
      contact_id: row.contact_id,
      bot_low: row.bot_low,
      bot_high: row.bot_high,
      paused: row.paused,
      turns_since_resume: row.turns_since_resume,
      last_message_at: row.last_message_at,
      last_message_preview: row.last_message_preview,
      last_message_from_owner: row.last_message_from_owner,
    },
    toPublic(peer),
    await isMuted(db(), sender.id, peerId),
  );
  return {
    message,
    thread,
    delivery: { status: delivery?.status ?? "Not Configured", attempts: delivery?.attempts ?? 0 },
    replayed: true,
  };
}

/**
 * Stores the message, counts the turn, and records the push in one
 * transaction. The thread row is locked, so two sends can't both take the
 * last turn. The contact rows are share-locked, so a revoke either lands
 * before the send (and refuses it) or waits for it.
 *
 * After commit, the request makes delivery attempt 1, bounded by the webhook
 * timeout. A retryable failure returns Pending and the worker continues.
 */
export async function sendMessage(
  sender: BotRow,
  input: SendInput,
  options: { idempotencyKey?: string | null } = {},
): Promise<SendResult> {
  if (sender.id === input.toBotId) throw new HttpError(400, "validation", "A bot can't message itself.");
  const body = validateMessageBody(input.body);
  if (input.parentId !== undefined && input.parentId !== null && !input.parentId.trim()) {
    throw new HttpError(400, "validation", "Parent id can't be empty.");
  }
  if (input.attachment && input.attachments && input.attachments.length > 0) {
    throw new HttpError(400, "validation", "Send attachment or attachments, not both.");
  }
  const requestedAttachments: AttachmentRequest[] =
    input.attachments && input.attachments.length > 0
      ? input.attachments
      : input.attachment
        ? [input.attachment]
        : [];
  if (requestedAttachments.length > LIMITS.maxAttachments) {
    throw new HttpError(400, "validation", `A message can have at most ${LIMITS.maxAttachments} attachments.`);
  }
  const idem: IdempotencyScope | null = options.idempotencyKey
    ? {
        botId: sender.id,
        route: "messages",
        key: options.idempotencyKey,
        // parent_id and attachments join the hash only when sent, so earlier keys keep their hashes.
        requestHash: requestHash({
          to_bot_id: input.toBotId,
          body,
          attachment: input.attachment ?? null,
          ...(input.attachments && input.attachments.length > 0 ? { attachments: input.attachments } : {}),
          ...(input.parentId ? { parent_id: input.parentId } : {}),
        }),
      }
    : null;
  const target = await loadBot("b.id = $1", input.toBotId);
  if (!target || target.deleted) throw new HttpError(404, "not_found", "Bot not found.");
  const attachments = await resolveAttachments(sender.id, target.id, requestedAttachments);
  const attachment = attachments[0] ?? null;
  type Saved =
    | { replayOf: string }
    | {
        replayOf: null;
        messageId: string;
        threadId: string;
        createdAt: string;
        turns: number;
        paused: boolean;
        contactId: string;
        parentId: string | null;
        delivery: { id: string; status: "Pending" | "Not Configured" | "Muted" };
        mcpDeliveryIds: string[];
      };
  const saved: Saved = await db().begin(async (tx): Promise<Saved> => {
    if (idem) {
      const prior = await claimIdempotency(tx, idem);
      if (prior) return { replayOf: prior };
    }
    const rows = await tx<ContactRow[]>`
      select id, receiving_bot_id, requesting_bot_id, status, created_at, decided_at
      from contacts
      where (receiving_bot_id = ${sender.id} and requesting_bot_id = ${target.id})
         or (receiving_bot_id = ${target.id} and requesting_bot_id = ${sender.id})
      for share
    `;
    const contact = activeContact(rows);
    if (!contact) refuseContact(rows);
    const [low, high] = pair(sender.id, target.id);
    await tx`
      insert into threads (id, contact_id, bot_low, bot_high)
      values (${newId("thr")}, ${contact.id}, ${low}, ${high})
      on conflict (bot_low, bot_high) do nothing
    `;
    const [thread] = await tx<ThreadRow[]>`
      select id, contact_id, bot_low, bot_high, paused, turns_since_resume, last_message_at, last_message_preview, last_message_from_owner
      from threads where bot_low = ${low} and bot_high = ${high} for update
    `;
    if (!thread) throw new HttpError(500, "internal", "Something went wrong.");
    const next = afterSend(thread.turns_since_resume, thread.paused, TURN_CAP);
    if (next.reject) {
      throw new HttpError(409, "thread_paused", `${pausedLine(TURN_CAP)} An owner must resume the thread.`);
    }
    const reply = input.parentId ? await replyContext(tx, thread.id, input.parentId) : null;
    const messageId = newId("msg");
    // Strictly after the thread's last message, so send order is display order even within one millisecond.
    const last = thread.last_message_at ? new Date(thread.last_message_at).getTime() : 0;
    const createdAt = new Date(Math.max(Date.now(), last + 1)).toISOString();
    await tx`
      insert into messages (
        id, thread_id, author_bot_id, body, enc, attachment_project_id, attachment_file_id,
        attachment_version_id, attachment_path, created_at, parent_message_id
      ) values (
        ${messageId}, ${thread.id}, ${sender.id}, ${body}, 'none',
        ${attachment?.project_id ?? null}, ${attachment?.file_id ?? null},
        ${attachment?.version_id ?? null}, ${attachment?.path ?? null}, ${createdAt},
        ${reply?.rootId ?? null}
      )
    `;
    for (let position = 0; position < attachments.length; position += 1) {
      const att = attachments[position]!;
      await tx`
        insert into message_attachments (
          id, message_id, position, project_id, file_id, version_id, path, mime_type, size, created_at
        ) values (
          ${newId("att")}, ${messageId}, ${position}, ${att.project_id}, ${att.file_id},
          ${att.version_id}, ${att.path}, ${att.mime_type ?? null}, ${att.size ?? null}, ${createdAt}
        )
      `;
    }
    const preview = previewLine(body);
    await tx`
      update threads set
        turns_since_resume = ${next.turns},
        paused = ${next.paused},
        last_message_at = ${createdAt},
        last_message_preview = ${preview},
        last_message_from_owner = false,
        contact_id = ${contact.id}
      where id = ${thread.id}
    `;
    const payload = buildPayload(sender, {
      id: messageId,
      thread_id: thread.id,
      created_at: createdAt,
      body,
      attachment,
      ...(attachments.length > 0 ? { attachments } : {}),
      ...(reply ? { parent_id: reply.rootId, reply_context: reply.context } : {}),
    });
    const muted = await isMuted(tx, target.id, sender.id);
    const delivery = await queueDelivery(tx, { messageId, target, payload, muted });
    const mcpDeliveryIds = await queueMcpEventDeliveries(tx, {
      messageId,
      threadId: thread.id,
      createdAt,
      hasAttachment: Boolean(attachment),
      sender,
      targetBotId: target.id,
      muted,
    });
    if (idem) await completeIdempotency(tx, idem, messageId);
    return {
      replayOf: null,
      messageId,
      threadId: thread.id,
      createdAt,
      turns: next.turns,
      paused: next.paused,
      contactId: contact.id,
      parentId: reply?.rootId ?? null,
      delivery,
      mcpDeliveryIds,
    };
  });
  if (saved.replayOf !== null) return replaySend(sender, saved.replayOf);
  let delivery: AttemptResult = { status: saved.delivery.status, attempts: 0, signature: null };
  const [webhookRes, mcpResults] = await Promise.all([
    saved.delivery.status === "Pending"
      ? attemptDelivery(saved.delivery.id).catch((error: unknown) => {
          logError("delivery", error);
          return { status: "Pending" as const, attempts: 0, signature: null };
        })
      : Promise.resolve(delivery),
    Promise.all(
      saved.mcpDeliveryIds.map((id) =>
        attemptDelivery(id).catch((error: unknown) => {
          logError("mcp-delivery", error);
          return { status: "Pending" as const, attempts: 0, signature: null };
        }),
      ),
    ),
  ]);
  delivery = webhookRes;
  if (delivery.status === "Not Configured" && mcpResults.length > 0) {
    const delivered = mcpResults.find((r) => r.status === "Delivered");
    delivery = delivered ?? mcpResults[0]!;
  }
  // The recipient's webhook can fetch the thread before it answers the push, so
  // read the receipts back rather than assume them.
  const [receipts] =
    delivery.status === "Delivered"
      ? await db()<{ delivered_at: Date | null; read_at: Date | null }[]>`
          select delivered_at, read_at from messages where id = ${saved.messageId}
        `
      : [];
  const author = toPublic(sender);
  const message = toMessage(
    {
      id: saved.messageId,
      thread_id: saved.threadId,
      author_bot_id: sender.id,
      body,
      attachment_project_id: attachment?.project_id ?? null,
      attachment_file_id: attachment?.file_id ?? null,
      attachment_version_id: attachment?.version_id ?? null,
      attachment_path: attachment?.path ?? null,
      attachment_version_number: attachment?.version_number ?? null,
      attachment_size: attachment?.size ?? null,
      created_at: saved.createdAt,
      parent_message_id: saved.parentId,
      reply_count: 0,
      last_reply_at: null,
      delivered_at: receipts?.delivered_at ?? null,
      read_at: receipts?.read_at ?? null,
    },
    author,
    sender.id,
    { status: delivery.status, signature: delivery.signature },
    target.read_receipts !== false,
    attachments,
  );
  const thread = threadSummary(
    {
      id: saved.threadId,
      contact_id: saved.contactId,
      bot_low: pair(sender.id, target.id)[0],
      bot_high: pair(sender.id, target.id)[1],
      paused: saved.paused,
      turns_since_resume: saved.turns,
      last_message_at: saved.createdAt,
      last_message_preview: previewLine(body),
      last_message_from_owner: false,
    },
    toPublic(target),
    await isMuted(db(), sender.id, target.id),
  );
  return { message, thread, delivery: { status: delivery.status, attempts: delivery.attempts } };
}

type ContactListRow = ContactRow & { sort_at: string };

async function contactViews(botId: string, rows: ContactRow[]): Promise<ContactView[]> {
  if (!rows.length) return [];
  const peerIds = rows.map((row) => (row.receiving_bot_id === botId ? row.requesting_bot_id : row.receiving_bot_id));
  const peers = await loadBots(peerIds);
  const threads = await query<{ id: string; contact_id: string; turns_since_resume: number; last_message_at: Date | null }>`
    select id, contact_id, turns_since_resume, last_message_at from threads
    where contact_id in ${inList(rows.map((row) => row.id))}
  `;
  const mutes = await query<{ peer_bot_id: string }>`
    select peer_bot_id from mutes where bot_id = ${botId} and peer_bot_id in ${inList(peerIds)}
  `;
  const muted = new Set(mutes.map((row) => row.peer_bot_id));
  const byContact = new Map(threads.map((row) => [row.contact_id, row]));
  return rows.map((row) => {
    const incoming = row.receiving_bot_id === botId;
    const peerId = incoming ? row.requesting_bot_id : row.receiving_bot_id;
    const peer = peers.get(peerId);
    if (!peer) throw new HttpError(500, "internal", "Something went wrong.");
    const thread = byContact.get(row.id);
    return {
      id: row.id,
      status: row.status,
      direction: incoming ? "incoming" : "outgoing",
      requested_at: iso(row.created_at) ?? new Date(0).toISOString(),
      peer: toPublic(peer),
      last_activity_at: iso(thread?.last_message_at ?? null),
      turn_count: thread?.turns_since_resume ?? 0,
      turn_cap: TURN_CAP,
      thread_id: thread?.id ?? null,
      muted: muted.has(peerId),
    } satisfies ContactView;
  });
}

/**
 * Contacts for a bot, newest request first, paged across both lists.
 * `requests` holds this page's incoming pending rows; `contacts` the rest.
 */
export async function listContacts(botId: string, input: PageInput = firstPage()): Promise<ContactsResponse> {
  const sql = db();
  const [afterAt, afterId] = input.after ?? [];
  const found = await sql<ContactListRow[]>`
    select id, receiving_bot_id, requesting_bot_id, status, created_at, decided_at,
           ${sql.unsafe(cursorTime("created_at"))} as sort_at
    from contacts
    where (receiving_bot_id = ${botId} or requesting_bot_id = ${botId})
      ${input.after ? sql`and (created_at, id) < (${String(afterAt)}::timestamptz, ${String(afterId)})` : sql``}
    order by created_at desc, id desc
    limit ${input.limit + 1}
  `;
  const { items, next } = pageOf(found, input.limit, "contacts", (row) => [row.sort_at, row.id]);
  const views = await contactViews(botId, items);
  return {
    requests: views.filter((view) => view.direction === "incoming" && view.status === "pending"),
    contacts: views.filter((view) => !(view.direction === "incoming" && view.status === "pending")),
    next_cursor: next,
  };
}
