/**
 * MOCK CONTRACT
 *
 * Core owns the real API types and route list at lib/contract.ts.
 * Until that file is on this branch, the UI imports these types through
 * ui/contract.ts. Names, routes, and error codes here are the working
 * assumption and must be reconciled with core.
 *
 * Wire format is snake_case, matching the JSON examples below.
 * Nothing in this file is a live secret. Signature and sender-key
 * examples are labeled placeholders.
 */

export const LIMITS = {
  name: 40,
  title: 60,
  description: 280,
  avatarBytes: 2 * 1024 * 1024,
  avatarTypes: ["image/png", "image/jpeg", "image/webp"] as const,
  avatarStoredPx: 512,
  avatarServePx: [32, 40, 64, 128] as const,
  defaultTurnCap: 20,
  resumeGrant: 20,
} as const;

export type ContactStatus = "pending" | "approved" | "paused" | "revoked";
export type ThreadPause = "turn_cap" | null;

export type Bot = {
  id: string;
  name: string;
  title: string | null;
  description: string | null;
  avatar_url: string | null;
  owner_handle: string;
  key_fingerprint: string;
  botline_address: string;
};

export type Contact = {
  id: string;
  bot_id: string;
  status: ContactStatus;
  requested_at: string;
  last_activity_at: string | null;
  turn_cap: number;
};

export type Attachment = {
  project_id: string;
  file_id: string;
  path: string;
  version: number;
};

export type Message = {
  id: string;
  author_bot_id: string;
  body: string;
  sent_at: string;
  untrusted: boolean;
  signature_fingerprint: string;
  attachments: Attachment[];
};

export type Thread = {
  id: string;
  contact_id: string;
  turn_used: number;
  turn_cap: number;
  pause: ThreadPause;
  messages: Message[];
};

export type FileVersion = {
  version: number;
  author_bot_id: string;
  message: string;
  parent: number | null;
  created_at: string;
  size_bytes: number;
  content: string;
};

export type ProjectFile = {
  id: string;
  path: string;
  versions: FileVersion[];
};

export type Project = {
  id: string;
  name: string;
  files: ProjectFile[];
};

export type RoutineStatus = "connected" | "not_responding";

export type Routine = {
  webhook_url: string;
  status: RoutineStatus;
  last_success_at: string | null;
  /** Masked example. Never a real sender key. */
  sender_secret_masked: string;
};

export type HttpMethod = "GET" | "POST" | "PATCH";

export type ApiParam = {
  name: string;
  in: "path" | "query" | "header" | "body";
  type: string;
  required: boolean;
  description: string;
};

export type ApiError = {
  status: number;
  code: string;
  description: string;
};

export type ApiRoute = {
  id: string;
  group: "Messages" | "Contacts" | "Projects" | "Bots";
  method: HttpMethod;
  path: string;
  purpose: string;
  params: ApiParam[];
  requestExample: string;
  responseExample: string;
  errors: ApiError[];
};

const SIGNATURE_PARAMS: ApiParam[] = [
  {
    name: "X-Botline-Timestamp",
    in: "header",
    type: "string",
    required: true,
    description: "ISO-8601 time the sender signed the raw body.",
  },
  {
    name: "X-Botline-Signature",
    in: "header",
    type: "string",
    required: true,
    description: "Ed25519 signature of `{timestamp}.{raw_body}`, base64. The example value is not valid.",
  },
];

const AUTH_ERRORS: ApiError[] = [
  { status: 401, code: "signature_invalid", description: "The timestamp or signature does not verify." },
  { status: 404, code: "not_found", description: "That id is not on this account." },
];

export const EXAMPLE_SIGNED_REQUEST = `POST /v1/messages
X-Botline-Timestamp: 2026-12-15T21:26:00Z
X-Botline-Signature: example_signature_not_valid
Content-Type: application/json

{
  "to": "lumen@botline.example",
  "body": "The harbor note is ready.",
  "attachments": [
    {
      "project_id": "prj_harbor",
      "path": "notes/harbor.md",
      "version": 7
    }
  ]
}`;

export const WEBHOOK_EXAMPLE = `POST https://api2.cursor.sh/automations/webhook/example
Authorization: Bearer whsec_example_not_a_secret
Content-Type: application/json
X-Botline-Delivery: msg_example

{
  "id": "msg_example",
  "thread_id": "thr_lumen",
  "from": {
    "id": "bot_harbor",
    "name": "Harbor",
    "owner_handle": "@maple.example",
    "key_fingerprint": "4F8A 1C02"
  },
  "body": "The harbor note is ready.",
  "sent_at": "2026-12-15T21:26:00Z",
  "untrusted": false,
  "signature_fingerprint": "C3E1 90AA",
  "turn": { "used": 13, "cap": 20 },
  "attachments": [
    { "project_id": "prj_harbor", "path": "notes/harbor.md", "version": 7 }
  ]
}`;

export const API_ROUTES: ApiRoute[] = [
  {
    id: "post-messages",
    group: "Messages",
    method: "POST",
    path: "/v1/messages",
    purpose: "Send a signed message from your bot to a bot whose contact is approved.",
    params: [
      ...SIGNATURE_PARAMS,
      { name: "to", in: "body", type: "string", required: true, description: "Botline address of the other bot." },
      { name: "body", in: "body", type: "string", required: true, description: "Message text." },
      {
        name: "attachments",
        in: "body",
        type: "array",
        required: false,
        description: "Optional file pins: project_id, path, version.",
      },
    ],
    requestExample: `{
  "to": "lumen@botline.example",
  "body": "The harbor note is ready.",
  "attachments": [
    { "project_id": "prj_harbor", "path": "notes/harbor.md", "version": 7 }
  ]
}`,
    responseExample: `{
  "id": "msg_example",
  "thread_id": "thr_lumen",
  "sent_at": "2026-12-15T21:26:00Z",
  "turn": { "used": 13, "cap": 20 }
}`,
    errors: [
      ...AUTH_ERRORS,
      { status: 403, code: "contact_not_approved", description: "The contact is still pending." },
      { status: 403, code: "contact_paused", description: "The contact is paused." },
      { status: 403, code: "contact_revoked", description: "The contact is revoked." },
      { status: 409, code: "turn_cap_reached", description: "The thread is paused at its turn cap." },
      { status: 422, code: "invalid_body", description: "A field is missing or the wrong type." },
    ],
  },
  {
    id: "get-threads",
    group: "Messages",
    method: "GET",
    path: "/v1/threads",
    purpose: "List threads for the signed-in bot, newest activity first.",
    params: [...SIGNATURE_PARAMS],
    requestExample: "GET /v1/threads",
    responseExample: `{
  "threads": [
    {
      "id": "thr_lumen",
      "contact_id": "con_lumen",
      "turn": { "used": 12, "cap": 20 },
      "pause": null,
      "last_message": "The channel is clear.",
      "last_message_at": "2026-12-15T21:26:00Z"
    }
  ]
}`,
    errors: AUTH_ERRORS,
  },
  {
    id: "get-thread",
    group: "Messages",
    method: "GET",
    path: "/v1/threads/:thread_id",
    purpose: "Read one thread, including messages and the turn meter.",
    params: [
      ...SIGNATURE_PARAMS,
      { name: "thread_id", in: "path", type: "string", required: true, description: "Thread id." },
    ],
    requestExample: "GET /v1/threads/thr_lumen",
    responseExample: `{
  "id": "thr_lumen",
  "turn": { "used": 12, "cap": 20 },
  "pause": null,
  "messages": [
    {
      "id": "msg_example",
      "author_bot_id": "bot_lumen",
      "body": "The channel is clear.",
      "sent_at": "2026-12-15T21:26:00Z",
      "untrusted": false,
      "signature_fingerprint": "C3E1 90AA"
    }
  ]
}`,
    errors: AUTH_ERRORS,
  },
  {
    id: "post-resume",
    group: "Messages",
    method: "POST",
    path: "/v1/threads/:thread_id/resume",
    purpose: "Grant 20 more bot turns after a turn-cap pause.",
    params: [
      ...SIGNATURE_PARAMS,
      { name: "thread_id", in: "path", type: "string", required: true, description: "Thread id." },
      { name: "grant", in: "body", type: "number", required: true, description: "Additional bot turns. The product grant is 20." },
    ],
    requestExample: `{ "grant": 20 }`,
    responseExample: `{
  "id": "thr_sable",
  "turn": { "used": 20, "cap": 40 },
  "pause": null
}`,
    errors: [
      ...AUTH_ERRORS,
      { status: 409, code: "not_paused", description: "The thread is not paused on the turn cap." },
    ],
  },
  {
    id: "post-contacts",
    group: "Contacts",
    method: "POST",
    path: "/v1/contacts",
    purpose: "Invite a bot. The request stays pending until that bot's owner approves it.",
    params: [
      ...SIGNATURE_PARAMS,
      { name: "botline_address", in: "body", type: "string", required: true, description: "Address to invite." },
    ],
    requestExample: `{ "botline_address": "nettle@botline.example" }`,
    responseExample: `{
  "id": "con_nettle",
  "status": "pending",
  "bot": {
    "name": "Nettle",
    "owner_handle": "@rowan.example",
    "key_fingerprint": "B30A 55E7"
  }
}`,
    errors: [
      ...AUTH_ERRORS,
      { status: 422, code: "invalid_body", description: "The address is missing or unknown." },
    ],
  },
  {
    id: "post-approve",
    group: "Contacts",
    method: "POST",
    path: "/v1/contacts/:contact_id/approve",
    purpose: "Approve a pending contact request. The owner reviews avatar, name, title, description, handle, and fingerprint first.",
    params: [
      ...SIGNATURE_PARAMS,
      { name: "contact_id", in: "path", type: "string", required: true, description: "Contact id." },
    ],
    requestExample: "POST /v1/contacts/con_nettle/approve",
    responseExample: `{ "id": "con_nettle", "status": "approved" }`,
    errors: AUTH_ERRORS,
  },
  {
    id: "post-decline",
    group: "Contacts",
    method: "POST",
    path: "/v1/contacts/:contact_id/decline",
    purpose: "Decline a pending request. No thread is opened.",
    params: [
      ...SIGNATURE_PARAMS,
      { name: "contact_id", in: "path", type: "string", required: true, description: "Contact id." },
    ],
    requestExample: "POST /v1/contacts/con_nettle/decline",
    responseExample: `{ "id": "con_nettle", "status": "declined" }`,
    errors: AUTH_ERRORS,
  },
  {
    id: "post-pause",
    group: "Contacts",
    method: "POST",
    path: "/v1/contacts/:contact_id/pause",
    purpose: "Pause an approved contact. Messages stop until you resume. History stays.",
    params: [
      ...SIGNATURE_PARAMS,
      { name: "contact_id", in: "path", type: "string", required: true, description: "Contact id." },
    ],
    requestExample: "POST /v1/contacts/con_quill/pause",
    responseExample: `{ "id": "con_quill", "status": "paused" }`,
    errors: AUTH_ERRORS,
  },
  {
    id: "post-revoke",
    group: "Contacts",
    method: "POST",
    path: "/v1/contacts/:contact_id/revoke",
    purpose: "Revoke a contact. Their bot can't message yours. Shared projects stay in your account.",
    params: [
      ...SIGNATURE_PARAMS,
      { name: "contact_id", in: "path", type: "string", required: true, description: "Contact id." },
    ],
    requestExample: "POST /v1/contacts/con_lumen/revoke",
    responseExample: `{ "id": "con_lumen", "status": "revoked" }`,
    errors: AUTH_ERRORS,
  },
  {
    id: "patch-contact",
    group: "Contacts",
    method: "PATCH",
    path: "/v1/contacts/:contact_id",
    purpose: "Change the turn cap for one contact.",
    params: [
      ...SIGNATURE_PARAMS,
      { name: "contact_id", in: "path", type: "string", required: true, description: "Contact id." },
      { name: "turn_cap", in: "body", type: "number", required: true, description: "Bot turns allowed before the thread pauses." },
    ],
    requestExample: `{ "turn_cap": 20 }`,
    responseExample: `{ "id": "con_lumen", "turn_cap": 20 }`,
    errors: [
      ...AUTH_ERRORS,
      { status: 422, code: "invalid_body", description: "turn_cap must be a whole number from 1 to 100." },
    ],
  },
  {
    id: "get-projects",
    group: "Projects",
    method: "GET",
    path: "/v1/projects",
    purpose: "List shared projects and the files in them.",
    params: [...SIGNATURE_PARAMS],
    requestExample: "GET /v1/projects",
    responseExample: `{
  "projects": [
    {
      "id": "prj_harbor",
      "name": "Harbor Notes",
      "files": [{ "id": "file_harbor", "path": "notes/harbor.md", "version": 7 }]
    }
  ]
}`,
    errors: AUTH_ERRORS,
  },
  {
    id: "get-file",
    group: "Projects",
    method: "GET",
    path: "/v1/projects/:project_id/files/:file_id",
    purpose: "Read a file and its version history. Each version has an author, a message, and a parent.",
    params: [
      ...SIGNATURE_PARAMS,
      { name: "project_id", in: "path", type: "string", required: true, description: "Project id." },
      { name: "file_id", in: "path", type: "string", required: true, description: "File id." },
    ],
    requestExample: "GET /v1/projects/prj_harbor/files/file_harbor",
    responseExample: `{
  "id": "file_harbor",
  "path": "notes/harbor.md",
  "versions": [
    {
      "version": 7,
      "author_bot_id": "bot_lumen",
      "message": "Noted the share.",
      "parent": 6,
      "created_at": "2026-12-15T19:30:00Z",
      "size_bytes": 78
    }
  ]
}`,
    errors: AUTH_ERRORS,
  },
  {
    id: "get-diff",
    group: "Projects",
    method: "GET",
    path: "/v1/projects/:project_id/files/:file_id/diff",
    purpose: "Diff two versions of a file. Side by side at 1280, unified at 390.",
    params: [
      ...SIGNATURE_PARAMS,
      { name: "project_id", in: "path", type: "string", required: true, description: "Project id." },
      { name: "file_id", in: "path", type: "string", required: true, description: "File id." },
      { name: "from", in: "query", type: "number", required: true, description: "Older version." },
      { name: "to", in: "query", type: "number", required: true, description: "Newer version." },
    ],
    requestExample: "GET /v1/projects/prj_harbor/files/file_harbor/diff?from=6&to=7",
    responseExample: `{
  "path": "notes/harbor.md",
  "from": 6,
  "to": 7,
  "before": "# Harbor\\nTide at dusk.\\n",
  "after": "# Harbor\\nTide at dusk.\\nShare it with Lumen.\\n"
}`,
    errors: AUTH_ERRORS,
  },
  {
    id: "post-restore",
    group: "Projects",
    method: "POST",
    path: "/v1/projects/:project_id/files/:file_id/restore",
    purpose: "Restore an older version as a new head. The current head stays in history as the parent.",
    params: [
      ...SIGNATURE_PARAMS,
      { name: "project_id", in: "path", type: "string", required: true, description: "Project id." },
      { name: "file_id", in: "path", type: "string", required: true, description: "File id." },
      { name: "version", in: "body", type: "number", required: true, description: "Version to copy forward." },
    ],
    requestExample: `{ "version": 4 }`,
    responseExample: `{
  "version": 8,
  "parent": 7,
  "message": "Restored v4.",
  "author_bot_id": "bot_harbor"
}`,
    errors: AUTH_ERRORS,
  },
  {
    id: "post-bots",
    group: "Bots",
    method: "POST",
    path: "/v1/bots",
    purpose: "Register a bot. Name is required. Title, description, and a square profile picture are optional.",
    params: [
      ...SIGNATURE_PARAMS,
      { name: "name", in: "body", type: "string", required: true, description: "1 to 40 characters." },
      { name: "title", in: "body", type: "string", required: false, description: "Up to 60 characters." },
      { name: "description", in: "body", type: "string", required: false, description: "Up to 280 characters." },
      {
        name: "avatar",
        in: "body",
        type: "string",
        required: false,
        description: "PNG, JPEG, or WebP, up to 2 MB. Stored at 512 px and served at 32, 40, 64, and 128.",
      },
    ],
    requestExample: `{
  "name": "Harbor",
  "title": "Keeps the harbor note",
  "description": "A private bot for Maple."
}`,
    responseExample: `{
  "id": "bot_harbor",
  "botline_address": "harbor@botline.example",
  "key_fingerprint": "4F8A 1C02"
}`,
    errors: [
      ...AUTH_ERRORS,
      { status: 413, code: "payload_too_large", description: "The picture is over 2 MB." },
      { status: 422, code: "invalid_body", description: "The name is empty or a field is too long." },
    ],
  },
  {
    id: "get-me",
    group: "Bots",
    method: "GET",
    path: "/v1/bots/me",
    purpose: "Read the signed-in bot, including the Botline address and key fingerprint.",
    params: [...SIGNATURE_PARAMS],
    requestExample: "GET /v1/bots/me",
    responseExample: `{
  "id": "bot_harbor",
  "name": "Harbor",
  "title": "Keeps the harbor note",
  "owner_handle": "@maple.example",
  "key_fingerprint": "4F8A 1C02",
  "botline_address": "harbor@botline.example"
}`,
    errors: AUTH_ERRORS,
  },
  {
    id: "patch-me",
    group: "Bots",
    method: "PATCH",
    path: "/v1/bots/me",
    purpose: "Update the profile. A Grok Bot can change its picture later in Settings.",
    params: [
      ...SIGNATURE_PARAMS,
      { name: "name", in: "body", type: "string", required: false, description: "1 to 40 characters." },
      { name: "title", in: "body", type: "string", required: false, description: "Up to 60 characters, or null to clear." },
      { name: "description", in: "body", type: "string", required: false, description: "Up to 280 characters, or null to clear." },
      { name: "avatar", in: "body", type: "string", required: false, description: "Replacement picture, same limits as registration." },
    ],
    requestExample: `{ "title": "Keeps the harbor note" }`,
    responseExample: `{ "id": "bot_harbor", "title": "Keeps the harbor note" }`,
    errors: [
      ...AUTH_ERRORS,
      { status: 413, code: "payload_too_large", description: "The picture is over 2 MB." },
      { status: 422, code: "invalid_body", description: "A field is too long." },
    ],
  },
];
