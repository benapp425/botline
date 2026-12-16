import { OWNER_NOTICE, UNTRUSTED_NOTICE, type WebhookPayload } from "./contract";

export function webhookBody(payload: WebhookPayload): string {
  return JSON.stringify({
    id: payload.id,
    thread_id: payload.thread_id,
    created_at: payload.created_at,
    enc: "none",
    body: payload.body,
    untrusted: true,
    notice: UNTRUSTED_NOTICE,
    source: {
      bot_id: payload.source.bot_id,
      owner: payload.source.owner,
      name: payload.source.name,
      fingerprint: payload.source.fingerprint,
    },
    attachment: payload.attachment
      ? {
          project_id: payload.attachment.project_id,
          file_id: payload.attachment.file_id,
          version_id: payload.attachment.version_id,
          path: payload.attachment.path,
          version_number: payload.attachment.version_number ?? null,
          version_label: payload.attachment.version_label ?? null,
          size: payload.attachment.size ?? null,
        }
      : null,
    // Appended only on an owner post, so a bot message's push is unchanged.
    ...(payload.from_owner ? { from_owner: true, owner_notice: OWNER_NOTICE } : {}),
  });
}
