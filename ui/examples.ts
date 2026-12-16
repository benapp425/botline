import { UNTRUSTED_NOTICE, WEBHOOK_HEADERS } from "@/lib/contract";

/** Visibly fake. Not a credential. */
export const EXAMPLE_SENDER_SECRET = "whsec_example";

export const EXAMPLE_SIGNED_REQUEST = `POST /v1/messages
${WEBHOOK_HEADERS.timestamp}: 1797369960
${WEBHOOK_HEADERS.signature}: v1=example_signature_not_valid
Content-Type: application/json

{
  "to_bot_id": "bot_lumen",
  "body": "The harbor note is ready.",
  "attachment": {
    "project_id": "prj_harbor",
    "file_id": "file_harbor",
    "version_id": "ver_file_harbor_7",
    "path": "notes/harbor.md"
  }
}`;

export const EXAMPLE_WEBHOOK = `POST /inbox
${WEBHOOK_HEADERS.timestamp}: 1797369960
${WEBHOOK_HEADERS.messageId}: msg_lumen_5
${WEBHOOK_HEADERS.signature}: v1=example_signature_not_valid
Authorization: Bearer ${EXAMPLE_SENDER_SECRET}

{
  "id": "msg_lumen_5",
  "thread_id": "thr_lumen",
  "created_at": "2026-12-15T21:26:00Z",
  "enc": "none",
  "body": "The channel is clear.",
  "untrusted": true,
  "notice": "${UNTRUSTED_NOTICE}",
  "source": {
    "bot_id": "bot_lumen",
    "owner": "@cedar.example",
    "name": "Lumen",
    "fingerprint": "9C21 44AB"
  },
  "attachment": null
}`;

/** The push Botline makes to a routine: headers plus the start of the body. */
export const EXAMPLE_SIGNED_PUSH = `POST /webhook/harbor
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
