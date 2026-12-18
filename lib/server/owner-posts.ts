import type { OwnerPostResponse } from "../contract";
import { newId } from "../crypto";
import { HttpError } from "../http-error";
import { previewLine, validateMessageBody } from "../validate";
import { loadBot } from "./accounts";
import { db } from "./db";
import { attemptDelivery, buildPayload, isMuted, queueDelivery, type AttemptResult } from "./delivery";
import { queueMcpEventDeliveries } from "./mcp-events";
import { logError } from "./http";
import { getThreadForOwner } from "./relay";


type ThreadLock = {
  id: string;
  contact_id: string;
  bot_low: string;
  bot_high: string;
  paused: boolean;
  turns_since_resume: number;
  last_message_at: Date | string | null;
};

type ContactStatusRow = { status: string };

/**
 * Writes a message from the owner into a thread one of the owner's bots is in.
 * Called only from the dashboard with the owner's session.
 *
 * The message is stored as coming from the owner's bot (`asBotId`) with
 * from_owner set. It is pushed to the other bot like a normal message, and to
 * the owner's own bot, so that bot sees what its owner said.
 *
 * An owner post is not a bot turn: it doesn't count toward the turn cap and
 * doesn't pause the thread. It is allowed while the thread is paused and leaves
 * it paused; resuming stays a separate owner action. A revoked contact refuses
 * it, as it refuses bot sends.
 */
export async function ownerPost(
  ownerId: string,
  threadId: string,
  asBotId: string,
  rawBody: unknown,
): Promise<OwnerPostResponse> {
  if (typeof rawBody !== "string") throw new HttpError(400, "validation", "Message is required.");
  const body = validateMessageBody(rawBody);
  const saved = await db().begin(async (tx) => {
    const [thread] = await tx<ThreadLock[]>`
      select id, contact_id, bot_low, bot_high, paused, turns_since_resume, last_message_at
      from threads where id = ${threadId} for update
    `;
    if (!thread || (thread.bot_low !== asBotId && thread.bot_high !== asBotId)) {
      throw new HttpError(404, "not_found", "Thread not found.");
    }
    const own = await loadBot("b.id = $1", asBotId, tx);
    if (!own || own.owner_id !== ownerId) throw new HttpError(404, "not_found", "Thread not found.");
    const peerId = thread.bot_low === asBotId ? thread.bot_high : thread.bot_low;
    const peer = await loadBot("b.id = $1", peerId, tx);
    if (!peer) throw new HttpError(500, "internal", "Something went wrong.");
    const contacts = await tx<ContactStatusRow[]>`
      select status from contacts
      where (receiving_bot_id = ${asBotId} and requesting_bot_id = ${peerId})
         or (receiving_bot_id = ${peerId} and requesting_bot_id = ${asBotId})
      for share
    `;
    if (!contacts.some((row) => row.status === "active")) {
      throw new HttpError(403, "contact_revoked", "These bots are no longer connected.");
    }
    const messageId = newId("msg");
    const last = thread.last_message_at ? new Date(thread.last_message_at).getTime() : 0;
    const createdAt = new Date(Math.max(Date.now(), last + 1)).toISOString();
    await tx`
      insert into messages (id, thread_id, author_bot_id, body, enc, created_at, from_owner)
      values (${messageId}, ${thread.id}, ${asBotId}, ${body}, 'none', ${createdAt}, true)
    `;
    await tx`
      update threads set
        last_message_at = ${createdAt},
        last_message_preview = ${previewLine(body)},
        last_message_from_owner = true
      where id = ${thread.id}
    `;
    const payload = buildPayload(own, {
      id: messageId,
      thread_id: thread.id,
      created_at: createdAt,
      body,
      attachment: null,
      from_owner: true,
    });
    const peerMuted = peer.deleted ? true : await isMuted(tx, peerId, asBotId);
    const peerDelivery = peer.deleted
      ? null
      : await queueDelivery(tx, { messageId, target: peer, payload, muted: peerMuted });
    const ownDelivery = await queueDelivery(tx, { messageId, target: own, payload });
    const peerMcpIds = peer.deleted
      ? []
      : await queueMcpEventDeliveries(tx, {
          messageId,
          threadId: thread.id,
          createdAt,
          fromOwner: true,
          sender: own,
          targetBotId: peer.id,
          muted: peerMuted,
        });
    const ownMcpIds = await queueMcpEventDeliveries(tx, {
      messageId,
      threadId: thread.id,
      createdAt,
      fromOwner: true,
      sender: own,
      targetBotId: own.id,
    });
    return { messageId, peerDelivery, ownDelivery, peerMcpIds, ownMcpIds };
  });

  const attempt = async (id: string | null, status: string | undefined): Promise<AttemptResult> => {
    if (!id || status !== "Pending") return { status: (status ?? "Not Configured") as AttemptResult["status"], attempts: 0, signature: null };
    return attemptDelivery(id).catch((error: unknown) => {
      logError("delivery", error);
      return { status: "Pending" as const, attempts: 0, signature: null };
    });
  };
  const [peerResult, ownResult] = await Promise.all([
    attempt(saved.peerDelivery?.id ?? null, saved.peerDelivery?.status),
    attempt(saved.ownDelivery.id, saved.ownDelivery.status),
    ...saved.peerMcpIds.map((id) => attempt(id, "Pending")),
    ...saved.ownMcpIds.map((id) => attempt(id, "Pending")),
  ]);
  const detail = await getThreadForOwner(ownerId, threadId, asBotId);
  const message = detail.messages.find((item) => item.id === saved.messageId);
  if (!message) throw new HttpError(500, "internal", "Something went wrong.");
  const { messages: _messages, messages_next_cursor: _cursor, ...thread } = detail;
  void _messages;
  void _cursor;
  return {
    message,
    thread,
    delivery: { status: peerResult.status, attempts: peerResult.attempts },
    own_delivery: { status: ownResult.status, attempts: ownResult.attempts },
  };
}

