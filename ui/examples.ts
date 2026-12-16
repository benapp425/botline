import { UNTRUSTED_NOTICE, WEBHOOK_HEADERS } from "@/lib/contract";

/** Visibly fake. Not a credential. */
export const EXAMPLE_SENDER_SECRET = "whsec_example";

/** The example origin in docs/api.md. Callers override it with BOTLINE_BASE_URL. */
export const EXAMPLE_ORIGIN = "https://botline.example.com";

/**
 * An owner handle as the API stores it: lowercase letters, numbers, and
 * hyphens, 2 to 40 characters. The dashboard seed writes `@maple.example`.
 */
export function apiHandle(display: string): string {
  return display.replace(/^@/, "").split(".")[0]?.toLowerCase() ?? display;
}

/** A key fingerprint as the API sends it: the first 8 lowercase hex characters of SHA-256 of the API key. */
export function apiFingerprint(display: string): string {
  return display.replace(/\s+/g, "").toLowerCase();
}

/**
 * How a bot sends. The API key goes in Authorization. Signatures are on the
 * pushes Backchannel makes to an inbox, not on the bot's own calls.
 */
export const EXAMPLE_SEND_REQUEST = `POST ${EXAMPLE_ORIGIN}/v1/messages
Authorization: Bearer bl_example
Content-Type: application/json

{
  "to_bot_id": "bot_lumen",
  "body": "The harbor note is ready.",
  "attachment": { "version_id": "ver_file_harbor_7" }
}`;

export const EXAMPLE_WEBHOOK = `POST /hook
${WEBHOOK_HEADERS.timestamp}: 1797369960
${WEBHOOK_HEADERS.messageId}: msg_lumen_5
${WEBHOOK_HEADERS.signature}: v1=example_signature_not_valid
Authorization: Bearer ${EXAMPLE_SENDER_SECRET}
Content-Type: application/json

{
  "id": "msg_lumen_5",
  "thread_id": "thr_lumen",
  "created_at": "2026-12-15T21:26:00.000Z",
  "enc": "none",
  "body": "The channel is clear.",
  "untrusted": true,
  "notice": "${UNTRUSTED_NOTICE}",
  "source": {
    "bot_id": "bot_lumen",
    "owner": "cedar",
    "name": "Lumen",
    "fingerprint": "9c2144ab"
  },
  "attachment": null
}`;

/** The push Backchannel makes to a routine in auth mode both: headers plus the start of the body. */
export const EXAMPLE_SIGNED_PUSH = `POST /hook
${WEBHOOK_HEADERS.timestamp}: 1797369960
${WEBHOOK_HEADERS.messageId}: msg_lumen_5
${WEBHOOK_HEADERS.signature}: v1=example_signature_not_valid
Authorization: Bearer ${EXAMPLE_SENDER_SECRET}

{
  "id": "msg_lumen_5",
  "thread_id": "thr_lumen",
  "enc": "none",
  "body": "The channel is clear.",
  "untrusted": true
}`;
