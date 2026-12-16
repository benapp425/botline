import {
  pausedLine,
  TURN_CAP,
  UNTRUSTED_NOTICE,
  type ContactView,
  type DeliveryStatus,
  type MessageView,
  type PublicBot,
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
import { attemptDelivery, buildPayload, queueDelivery, type AttemptResult } from "./delivery";
import { logError } from "./http";
import { claimIdempotency, completeIdempotency, requestHash, type IdempotencyScope } from "./idempotency";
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

function threadSummary(thread: ThreadRow, peer: PublicBot): ThreadSummary {
  return {
    id: thread.id,
    peer,
    last_message: thread.last_message_preview,
    last_message_at: iso(thread.last_message_at),
    turn_count: thread.turns_since_resume,
    turn_cap: TURN_CAP,
    paused: thread.paused,
    status_label: thread.paused ? "Paused" : "Live",
    contact_id: thread.contact_id,
  };
}

async function threadById(threadId: string, tx?: Tx): Promise<ThreadRow | null> {
  const q = tx ?? db();
  const [row] = await q<ThreadRow[]>`
    select id, contact_id, bot_low, bot_high, paused, turns_since_resume, last_message_at, last_message_preview
    from threads where id = ${threadId}
  `;
  return row ?? null;
}

/** Pause and resume are one locked read-modify-write, so the summary matches what was stored. */
async function setThreadState(ownerId: string, threadId: string, resume: boolean): Promise<ThreadSummary> {
  const thread = await db().begin(async (tx) => {
    const [row] = await tx<ThreadRow[]>`
      select id, contact_id, bot_low, bot_high, paused, turns_since_resume, last_message_at, last_message_preview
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
          returning id, contact_id, bot_low, bot_high, paused, turns_since_resume, last_message_at, last_message_preview
        `
      : await tx<ThreadRow[]>`
          update threads set paused = true where id = ${threadId}
          returning id, contact_id, bot_low, bot_high, paused, turns_since_resume, last_message_at, last_message_preview
        `;
    if (!updated) throw new HttpError(404, "not_found", "Thread not found.");
    return { row: updated, peerId: ids.includes(updated.bot_low) ? updated.bot_high : updated.bot_low };
  });
  const peer = await loadBot("b.id = $1", thread.peerId);
  if (!peer) throw new HttpError(500, "internal", "Something went wrong.");
  return threadSummary(thread.row, toPublic(peer));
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
  created_at: Date | string;
};

function toMessage(
  row: MessageRow,
  author: PublicBot,
  viewerId: string,
  delivery: { status: string; signature: string | null } | undefined,
): MessageView {
  const untrusted = row.author_bot_id !== viewerId;
  return {
    id: row.id,
    thread_id: row.thread_id,
    created_at: iso(row.created_at) ?? new Date(0).toISOString(),
    enc: "none",
    body: row.body,
    untrusted,
    notice: untrusted ? UNTRUSTED_NOTICE : null,
    source: {
      bot_id: author.id,
      owner: author.owner_handle,
      name: author.name,
      fingerprint: author.fingerprint,
    },
    author,
    verified: delivery?.status === "Delivered",
    signature_fingerprint: delivery?.signature ? delivery.signature.slice(0, 8) : null,
    attachment: row.attachment_version_id
      ? {
          project_id: row.attachment_project_id ?? "",
          file_id: row.attachment_file_id ?? "",
          version_id: row.attachment_version_id,
          path: row.attachment_path ?? "",
        }
      : null,
  };
}

async function listMessages(threadId: string, viewerId: string): Promise<MessageView[]> {
  const rows = await db()<MessageRow[]>`
    select id, thread_id, author_bot_id, body, attachment_project_id, attachment_file_id,
           attachment_version_id, attachment_path, created_at
    from messages where thread_id = ${threadId}
    order by created_at asc, id asc
  `;
  if (!rows.length) return [];
  const authors = await loadBots([...new Set(rows.map((row) => row.author_bot_id))]);
  const deliveries = await query<{ message_id: string; status: string; signature: string | null }>`
    select message_id, status, signature from deliveries where message_id in ${inList(rows.map((row) => row.id))}
  `;
  const byMessage = new Map(deliveries.map((row) => [row.message_id, row]));
  return rows.map((row) => {
    const author = authors.get(row.author_bot_id);
    if (!author) throw new HttpError(500, "internal", "Something went wrong.");
    return toMessage(row, toPublic(author), viewerId, byMessage.get(row.id));
  });
}

export async function listThreads(botId: string): Promise<ThreadSummary[]> {
  const rows = await db()<ThreadRow[]>`
    select t.id, t.contact_id, t.bot_low, t.bot_high, t.paused, t.turns_since_resume,
           t.last_message_at, t.last_message_preview
    from threads t
    join contacts c on c.id = t.contact_id
    where c.receiving_bot_id = ${botId} or c.requesting_bot_id = ${botId}
    order by t.last_message_at desc nulls last, t.id
  `;
  const peers = await loadBots(rows.map((row) => (row.bot_low === botId ? row.bot_high : row.bot_low)));
  return rows.map((row) => {
    const peerId = row.bot_low === botId ? row.bot_high : row.bot_low;
    const peer = peers.get(peerId);
    if (!peer) throw new HttpError(500, "internal", "Something went wrong.");
    return threadSummary(row, toPublic(peer));
  });
}

export async function getThread(threadId: string, viewerId: string): Promise<ThreadDetail> {
  const thread = await threadById(threadId);
  if (!thread || (thread.bot_low !== viewerId && thread.bot_high !== viewerId)) {
    throw new HttpError(404, "not_found", "Thread not found.");
  }
  const peer = await loadBot("b.id = $1", thread.bot_low === viewerId ? thread.bot_high : thread.bot_low);
  if (!peer) throw new HttpError(500, "internal", "Something went wrong.");
  return { ...threadSummary(thread, toPublic(peer)), messages: await listMessages(threadId, viewerId) };
}

export async function getThreadForOwner(ownerId: string, threadId: string, asBotId: string): Promise<ThreadDetail> {
  const bot = await loadBot("b.id = $1", asBotId);
  if (!bot || bot.owner_id !== ownerId) throw new HttpError(404, "not_found", "Bot not found.");
  return getThread(threadId, asBotId);
}

async function checkAttachment(
  senderId: string,
  attachment: { project_id: string; file_id: string; version_id: string; path: string } | null,
): Promise<typeof attachment> {
  if (!attachment) return null;
  const [row] = await db()<{ path: string; member: string | null }[]>`
    select f.path, pm.bot_id as member
    from versions v
    join files f on f.id = v.file_id
    left join project_members pm on pm.project_id = f.project_id and pm.bot_id = ${senderId}
    where v.id = ${attachment.version_id} and f.id = ${attachment.file_id} and f.project_id = ${attachment.project_id}
  `;
  if (!row || !row.member || row.path !== attachment.path) {
    throw new HttpError(404, "not_found", "Attachment not found.");
  }
  return attachment;
}

type SendInput = {
  toBotId: string;
  body: string;
  attachment: { project_id: string; file_id: string; version_id: string; path: string } | null;
};

export type SendResult = SendMessageResponse & { replayed?: boolean };

/** Rebuilds the response for a message this sender already sent under an idempotency key. */
async function replaySend(sender: BotRow, messageId: string): Promise<SendResult> {
  const [row] = await db()<(MessageRow & { contact_id: string; bot_low: string; bot_high: string; paused: boolean; turns_since_resume: number; last_message_at: Date | string | null; last_message_preview: string | null })[]>`
    select m.id, m.thread_id, m.author_bot_id, m.body, m.attachment_project_id, m.attachment_file_id,
           m.attachment_version_id, m.attachment_path, m.created_at,
           t.contact_id, t.bot_low, t.bot_high, t.paused, t.turns_since_resume, t.last_message_at, t.last_message_preview
    from messages m join threads t on t.id = m.thread_id
    where m.id = ${messageId} and m.author_bot_id = ${sender.id}
  `;
  if (!row) throw new HttpError(409, "idempotency_conflict", "That Idempotency-Key was used with a different request.");
  const [delivery] = await db()<{ status: DeliveryStatus; attempts: number; signature: string | null }[]>`
    select status, attempts, signature from deliveries where message_id = ${messageId} order by created_at limit 1
  `;
  const peerId = row.bot_low === sender.id ? row.bot_high : row.bot_low;
  const peer = await loadBot("b.id = $1", peerId);
  if (!peer) throw new HttpError(404, "not_found", "Bot not found.");
  const message = toMessage(row, toPublic(sender), sender.id, delivery);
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
    },
    toPublic(peer),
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
  const idem: IdempotencyScope | null = options.idempotencyKey
    ? {
        botId: sender.id,
        route: "messages",
        key: options.idempotencyKey,
        requestHash: requestHash({ to_bot_id: input.toBotId, body, attachment: input.attachment ?? null }),
      }
    : null;
  const target = await loadBot("b.id = $1", input.toBotId);
  if (!target) throw new HttpError(404, "not_found", "Bot not found.");
  const attachment = await checkAttachment(sender.id, input.attachment);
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
        delivery: { id: string; status: "Pending" | "Not Configured" };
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
      select id, contact_id, bot_low, bot_high, paused, turns_since_resume, last_message_at, last_message_preview
      from threads where bot_low = ${low} and bot_high = ${high} for update
    `;
    if (!thread) throw new HttpError(500, "internal", "Something went wrong.");
    const next = afterSend(thread.turns_since_resume, thread.paused, TURN_CAP);
    if (next.reject) {
      throw new HttpError(409, "thread_paused", `${pausedLine(TURN_CAP)} An owner must resume the thread.`);
    }
    const messageId = newId("msg");
    const createdAt = new Date().toISOString();
    await tx`
      insert into messages (
        id, thread_id, author_bot_id, body, enc, attachment_project_id, attachment_file_id,
        attachment_version_id, attachment_path, created_at
      ) values (
        ${messageId}, ${thread.id}, ${sender.id}, ${body}, 'none',
        ${attachment?.project_id ?? null}, ${attachment?.file_id ?? null},
        ${attachment?.version_id ?? null}, ${attachment?.path ?? null}, ${createdAt}
      )
    `;
    const preview = previewLine(body);
    await tx`
      update threads set
        turns_since_resume = ${next.turns},
        paused = ${next.paused},
        last_message_at = ${createdAt},
        last_message_preview = ${preview},
        contact_id = ${contact.id}
      where id = ${thread.id}
    `;
    const payload = buildPayload(sender, {
      id: messageId,
      thread_id: thread.id,
      created_at: createdAt,
      body,
      attachment,
    });
    const delivery = await queueDelivery(tx, { messageId, target, payload });
    if (idem) await completeIdempotency(tx, idem, messageId);
    return {
      replayOf: null,
      messageId,
      threadId: thread.id,
      createdAt,
      turns: next.turns,
      paused: next.paused,
      contactId: contact.id,
      delivery,
    };
  });
  if (saved.replayOf !== null) return replaySend(sender, saved.replayOf);
  let delivery: AttemptResult = { status: "Not Configured", attempts: 0, signature: null };
  if (saved.delivery.status === "Pending") {
    delivery = await attemptDelivery(saved.delivery.id).catch((error: unknown) => {
      logError("delivery", error);
      return { status: "Pending" as const, attempts: 0, signature: null };
    });
  }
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
      created_at: saved.createdAt,
    },
    author,
    sender.id,
    { status: delivery.status, signature: delivery.signature },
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
    },
    toPublic(target),
  );
  return { message, thread, delivery: { status: delivery.status, attempts: delivery.attempts } };
}

export async function listContacts(botId: string): Promise<{ requests: ContactView[]; contacts: ContactView[] }> {
  const rows = await db()<ContactRow[]>`
    select id, receiving_bot_id, requesting_bot_id, status, created_at, decided_at
    from contacts
    where receiving_bot_id = ${botId} or requesting_bot_id = ${botId}
    order by created_at desc
  `;
  const peerIds = rows.map((row) => (row.receiving_bot_id === botId ? row.requesting_bot_id : row.receiving_bot_id));
  const peers = await loadBots(peerIds);
  const threads = rows.length
    ? await query<{ id: string; contact_id: string; turns_since_resume: number; last_message_at: Date | null }>`
        select id, contact_id, turns_since_resume, last_message_at from threads
        where contact_id in ${inList(rows.map((row) => row.id))}
      `
    : [];
  const byContact = new Map(threads.map((row) => [row.contact_id, row]));
  const views = rows.map((row) => {
    const incoming = row.receiving_bot_id === botId;
    const peer = peers.get(incoming ? row.requesting_bot_id : row.receiving_bot_id);
    if (!peer) throw new HttpError(500, "internal", "Something went wrong.");
    const thread = byContact.get(row.id);
    const view: ContactView = {
      id: row.id,
      status: row.status,
      direction: incoming ? "incoming" : "outgoing",
      requested_at: iso(row.created_at) ?? new Date(0).toISOString(),
      peer: toPublic(peer),
      last_activity_at: iso(thread?.last_message_at ?? null),
      turn_count: thread?.turns_since_resume ?? 0,
      turn_cap: TURN_CAP,
      thread_id: thread?.id ?? null,
    };
    return view;
  });
  return {
    requests: views.filter((view) => view.direction === "incoming" && view.status === "pending"),
    contacts: views.filter((view) => !(view.direction === "incoming" && view.status === "pending")),
  };
}
