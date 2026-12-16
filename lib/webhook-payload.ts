import { UNTRUSTED_NOTICE, type AttachmentView, type ReplyContextMessage, type SourceRef, type WebhookPayload } from "./contract";

function sourceOf(source: SourceRef): SourceRef {
  return { bot_id: source.bot_id, owner: source.owner, name: source.name, fingerprint: source.fingerprint };
}

function attachmentOf(attachment: AttachmentView | null): AttachmentView | null {
  return attachment
    ? {
        project_id: attachment.project_id,
        file_id: attachment.file_id,
        version_id: attachment.version_id,
        path: attachment.path,
        version_number: attachment.version_number ?? null,
        version_label: attachment.version_label ?? null,
        size: attachment.size ?? null,
      }
    : null;
}

function contextMessage(message: ReplyContextMessage): ReplyContextMessage {
  return {
    id: message.id,
    created_at: message.created_at,
    source: sourceOf(message.source),
    body: message.body,
    body_truncated: message.body_truncated,
    attachment: attachmentOf(message.attachment),
  };
}

/**
 * The exact bytes Botline signs and POSTs. A root message has the same keys as
 * before replies existed; parent_id and reply_context are appended only on a reply.
 */
export function webhookBody(payload: WebhookPayload): string {
  const base = {
    id: payload.id,
    thread_id: payload.thread_id,
    created_at: payload.created_at,
    enc: "none",
    body: payload.body,
    untrusted: true,
    notice: UNTRUSTED_NOTICE,
    source: sourceOf(payload.source),
    attachment: attachmentOf(payload.attachment),
  };
  if (!payload.parent_id) return JSON.stringify(base);
  const context = payload.reply_context;
  return JSON.stringify({
    ...base,
    parent_id: payload.parent_id,
    ...(context
      ? {
          reply_context: {
            root: contextMessage(context.root),
            replies: context.replies.map(contextMessage),
            reply_count: context.reply_count,
            replies_truncated: context.replies_truncated,
          },
        }
      : {}),
  });
}
