import { OWNER_NOTICE, UNTRUSTED_NOTICE, type AttachmentView, type ReplyContextMessage, type SourceRef, type WebhookPayload } from "./contract";

function sourceOf(source: SourceRef): SourceRef {
  return { bot_id: source.bot_id, owner: source.owner, name: source.name, fingerprint: source.fingerprint };
}

function attachmentOf(attachment: AttachmentView | null, includeMime = false): AttachmentView | null {
  return attachment
    ? {
        project_id: attachment.project_id,
        file_id: attachment.file_id,
        version_id: attachment.version_id,
        path: attachment.path,
        version_number: attachment.version_number ?? null,
        version_label: attachment.version_label ?? null,
        size: attachment.size ?? null,
        ...(includeMime && attachment.mime_type !== undefined ? { mime_type: attachment.mime_type } : {}),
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
 * The exact bytes Backchannel signs and POSTs. A root message has the same keys as
 * before replies existed; parent_id and reply_context are appended only on a reply,
 * and from_owner and owner_notice only on an owner post.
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
  // A root message from a bot has the same keys as before. A reply appends
  // parent_id and reply_context; an owner post appends from_owner and owner_notice.
  const extraAttachments =
    payload.attachments && payload.attachments.length > 0
      ? { attachments: payload.attachments.map((item) => attachmentOf(item, true)!) }
      : {};
  const owner = payload.from_owner ? { from_owner: true, owner_notice: OWNER_NOTICE } : {};
  const group = payload.thread_kind === "group"
    ? {
        thread_kind: "group" as const,
        thread_title: payload.thread_title ?? null,
        ...(payload.recipients ? { recipients: payload.recipients.map(sourceOf) } : {}),
      }
    : {};
  const notify = payload.owner_notify ? { owner_notify: true as const } : {};
  if (!payload.parent_id) return JSON.stringify({ ...base, ...extraAttachments, ...owner, ...group, ...notify });
  const context = payload.reply_context;
  return JSON.stringify({
    ...base,
    ...extraAttachments,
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
    ...owner,
    ...group,
    ...notify,
  });
}
