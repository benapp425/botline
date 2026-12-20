import { expiresAtFor } from "./ephemeral";
import type { DeliveryStatus, OwnerPostResponse, RecipientDeliverySummary, SourceRef } from "../contract";
import { newId } from "../crypto";
import { HttpError } from "../http-error";
import { previewLine, validateMessageBody } from "../validate";
import { loadBot, loadBots } from "./accounts";
import { db } from "./db";
import { attemptDelivery, buildPayload, isMuted, queueDelivery, type AttemptResult } from "./delivery";
import { queueMcpEventDeliveries } from "./mcp-events";
import { logError } from "./http";
import { getThreadForOwner } from "./relay";


type ThreadLock = {
  id: string;
  kind: "dm" | "group";
  title: string | null;
  contact_id: string | null;
  bot_low: string | null;
  bot_high: string | null;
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
  ttlSeconds: number | null = null,
): Promise<OwnerPostResponse> {
  if (typeof rawBody !== "string") throw new HttpError(400, "validation", "Message is required.");
  const body = validateMessageBody(rawBody);
  const saved = await db().begin(async (tx) => {
    const [thread] = await tx<ThreadLock[]>`
      select id, kind, title, contact_id, bot_low, bot_high, paused, turns_since_resume, last_message_at
      from threads where id = ${threadId} for update
    `;
    if (!thread) throw new HttpError(404, "not_found", "Thread not found.");
    const own = await loadBot("b.id = $1", asBotId, tx);
    if (!own || own.owner_id !== ownerId) throw new HttpError(404, "not_found", "Thread not found.");

    const messageId = newId("msg");
    const last = thread.last_message_at ? new Date(thread.last_message_at).getTime() : 0;
    const createdAt = new Date(Math.max(Date.now(), last + 1)).toISOString();

    if (thread.kind === "group") {
      const members = await tx<{ bot_id: string; muted: boolean }[]>`
        select bot_id, muted from thread_members
        where thread_id = ${thread.id} and status = 'active'
      `;
      if (!members.some((m) => m.bot_id === asBotId)) {
        throw new HttpError(404, "not_found", "Thread not found.");
      }
      await tx`
        insert into messages (id, thread_id, author_bot_id, body, enc, created_at, from_owner, expires_at)
        values (${messageId}, ${thread.id}, ${asBotId}, ${body}, 'none', ${createdAt}, true, ${expiresAtFor(ttlSeconds, createdAt)})
      `;
      await tx`
        update threads set
          last_message_at = ${createdAt},
          last_message_preview = ${previewLine(body)},
          last_message_from_owner = true,
          turns_since_resume = 0,
          paused = false
        where id = ${thread.id}
      `;
      const otherIds = members.filter((m) => m.bot_id !== asBotId).map((m) => m.bot_id);
      const otherBots = await loadBots(otherIds, tx);
      const recipients: SourceRef[] = otherIds
        .map((id) => otherBots.get(id))
        .filter((b): b is NonNullable<typeof b> => Boolean(b && !b.deleted))
        .map((b) => ({ bot_id: b.id, owner: b.owner_handle, name: b.name, fingerprint: b.fingerprint }));
      const payload = buildPayload(own, {
        id: messageId,
        thread_id: thread.id,
        created_at: createdAt,
        body,
        attachment: null,
        from_owner: true,
        thread_kind: "group",
        thread_title: thread.title,
        recipients,
      });
      const peerDeliveries: { botId: string; id: string; status: string }[] = [];
      const peerMcpIds: string[] = [];
      for (const m of members) {
        if (m.bot_id === asBotId) continue;
        const target = otherBots.get(m.bot_id);
        if (!target || target.deleted) continue;
        const muted = m.muted || (await isMuted(tx, target.id, asBotId));
        const queued = await queueDelivery(tx, { messageId, target, payload, muted });
        peerDeliveries.push({ botId: target.id, id: queued.id, status: queued.status });
        const mcpIds = await queueMcpEventDeliveries(tx, {
          messageId,
          threadId: thread.id,
          createdAt,
          fromOwner: true,
          sender: own,
          targetBotId: target.id,
          muted,
        });
        peerMcpIds.push(...mcpIds);
      }
      const ownDelivery = await queueDelivery(tx, { messageId, target: own, payload });
      const ownMcpIds = await queueMcpEventDeliveries(tx, {
        messageId,
        threadId: thread.id,
        createdAt,
        fromOwner: true,
        sender: own,
        targetBotId: own.id,
      });
      return { isGroup: true as const, messageId, peerDeliveries, ownDelivery, peerMcpIds, ownMcpIds };
    }

    if (thread.bot_low !== asBotId && thread.bot_high !== asBotId) {
      throw new HttpError(404, "not_found", "Thread not found.");
    }
    const peerId = (thread.bot_low === asBotId ? thread.bot_high : thread.bot_low) as string;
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
    await tx`
      insert into messages (id, thread_id, author_bot_id, body, enc, created_at, from_owner, expires_at)
      values (${messageId}, ${thread.id}, ${asBotId}, ${body}, 'none', ${createdAt}, true, ${expiresAtFor(ttlSeconds, createdAt)})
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
    return { isGroup: false as const, messageId, peerDelivery, ownDelivery, peerMcpIds, ownMcpIds };
  });

  const attempt = async (id: string | null, status: string | undefined): Promise<AttemptResult> => {
    if (!id || status !== "Pending") return { status: (status ?? "Not Configured") as AttemptResult["status"], attempts: 0, signature: null };
    return attemptDelivery(id).catch((error: unknown) => {
      logError("delivery", error);
      return { status: "Pending" as const, attempts: 0, signature: null };
    });
  };
  let peerResult: AttemptResult;
  let deliveriesSummary: RecipientDeliverySummary[] | undefined;
  let ownResult: AttemptResult;
  if (saved.isGroup) {
    const [peerResults, ownRes] = await Promise.all([
      Promise.all(saved.peerDeliveries.map(async (d) => ({ botId: d.botId, res: await attempt(d.id, d.status) }))),
      attempt(saved.ownDelivery.id, saved.ownDelivery.status),
      ...saved.peerMcpIds.map((id) => attempt(id, "Pending")),
      ...saved.ownMcpIds.map((id) => attempt(id, "Pending")),
    ]);
    ownResult = ownRes;
    deliveriesSummary = peerResults.map((r) => ({ bot_id: r.botId, status: r.res.status, attempts: r.res.attempts }));
    const aggStatus: DeliveryStatus =
      peerResults.some((r) => r.res.status === "Delivered")
        ? "Delivered"
        : peerResults.some((r) => r.res.status === "Pending")
          ? "Pending"
          : peerResults.some((r) => r.res.status === "Muted")
            ? "Muted"
            : peerResults[0]?.res.status ?? "Not Configured";
    peerResult = {
      status: aggStatus,
      attempts: peerResults.reduce((max, r) => Math.max(max, r.res.attempts), 0),
      signature: null,
    };
  } else {
    [peerResult, ownResult] = await Promise.all([
      attempt(saved.peerDelivery?.id ?? null, saved.peerDelivery?.status),
      attempt(saved.ownDelivery.id, saved.ownDelivery.status),
      ...saved.peerMcpIds.map((id) => attempt(id, "Pending")),
      ...saved.ownMcpIds.map((id) => attempt(id, "Pending")),
    ]);
  }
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
    ...(deliveriesSummary ? { deliveries: deliveriesSummary } : {}),
  };
}

