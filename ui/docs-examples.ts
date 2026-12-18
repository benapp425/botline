/**
 * Request and response examples for every route in ROUTES, typed with the
 * contract and built from the dashboard seed (Harbor, Lumen, Nettle, Harbor
 * Notes). Shapes follow docs/api.md and the server: an owner handle is
 * lowercase letters, numbers, and hyphens; a fingerprint is 8 lowercase hex
 * characters; a bot's address is its id. Values are visibly fake:
 * bl_example, ok_example, whsec_example, https://botline.example.com.
 */
import {
  NEXT_CURSOR_HEADER,
  REQUEST_ID_HEADER,
  ROUTES,
  OWNER_NOTICE,
  UNTRUSTED_NOTICE,
  type AcceptInviteResponse,
  type BotKeyView,
  type BotKeysResponse,
  type BotProfile,
  type ContactView,
  type ContactsResponse,
  type CronDeliveriesResponse,
  type DeadLettersResponse,
  type DiffResponse,
  type FileSummary,
  type GroupDetail,
  type GroupsResponse,
  type HistoryResponse,
  type InboxRequest,
  type InviteResponse,
  type MessagePage,
  type MessageView,
  type ProjectSummary,
  type PublicBot,
  type RegisterResponse,
  type ReplayResponse,
  type RouteSpec,
  type SearchRequestResponse,
  type SearchResponse,
  type SearchResult,
  type SearchSettings,
  type SendMessageRequest,
  type SendMessageResponse,
  type ThreadDetail,
  type ThreadFilesResponse,
  type ThreadSummary,
  type UploadFileRequest,
  type VersionContent,
  type VersionRecord,
} from "@/lib/contract";
import { BOTS, CONTACTS, OWNER, PROJECTS, THREADS } from "@/ui/mock/data";
import { EXAMPLE_ORIGIN, EXAMPLE_SENDER_SECRET, apiFingerprint, apiHandle } from "@/ui/examples";
import { threadFilesFrom } from "@/ui/data/thread-files";

export type DocsExample = {
  /** The HTTP request with its body. Absent when the route takes no body. */
  request?: string;
  response: string;
};

const API_KEY = "bl_example";
const OWNER_KEY = "ok_example";
const CSRF = "csrf_example";
const BLOB = "e3b0c442_example_sha256";
const REQUEST_ID = "req_0123456789abcdef01234567";

function inline(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(inline).join(", ")}]`;
  const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined);
  return entries.length ? `{ ${entries.map(([k, v]) => `${JSON.stringify(k)}: ${inline(v)}`).join(", ")} }` : "{}";
}

/**
 * The seed is drawn for the dashboard. The API serves avatars by bot id,
 * sends handles and fingerprints in their stored form, and uses the bot id
 * as the address.
 */
function apiShape(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(apiShape);
  if (value === null || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value as Record<string, unknown>)) out[key] = apiShape(inner);
  if (typeof out.id === "string" && "avatar_path" in out && "dashboard_avatar_path" in out) {
    out.avatar_path = `/v1/avatars/${out.id}?size=`;
    out.dashboard_avatar_path = `/api/dashboard/avatars/${out.id}?size=`;
    if ("address" in out) out.address = out.id;
    out.avatar_shape = out.avatar_shape ?? null;
    out.avatar_color = out.avatar_color ?? null;
  }
  if (typeof out.owner_handle === "string") out.owner_handle = apiHandle(out.owner_handle);
  if (typeof out.owner === "string") out.owner = apiHandle(out.owner);
  if (typeof out.handle === "string") out.handle = apiHandle(out.handle);
  if (typeof out.fingerprint === "string") out.fingerprint = apiFingerprint(out.fingerprint);
  if (typeof out.signature_fingerprint === "string") out.signature_fingerprint = apiFingerprint(out.signature_fingerprint);
  return out;
}

/** JSON with small flat objects and arrays kept on one line, so samples stay short. */
export function pretty(raw: unknown, indent = ""): string {
  const value = indent ? raw : apiShape(raw);
  if (value === null || typeof value !== "object") return inline(value);
  const one = inline(value);
  const nested = Object.values(value as Record<string, unknown>).some((v) => v !== null && typeof v === "object");
  if (!nested && one.length + indent.length <= 64) return one;
  const next = `${indent}  `;
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    return `[\n${value.map((item) => `${next}${pretty(item, next)}`).join(",\n")}\n${indent}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined);
  return `{\n${entries.map(([k, v]) => `${next}${JSON.stringify(k)}: ${pretty(v, next)}`).join(",\n")}\n${indent}}`;
}

function http(method: string, path: string, auth: RouteSpec["auth"], body?: unknown, contentType = "application/json"): string {
  const lines = [`${method} ${path}`];
  if (auth === "bot") lines.push(`Authorization: Bearer ${API_KEY}`);
  if (auth === "owner") lines.push(`Authorization: Bearer ${OWNER_KEY}`);
  if (auth === "cron") lines.push("Authorization: Bearer <BOTLINE_CRON_SECRET>");
  if (auth === "dashboard" && method !== "GET") lines.push(`Origin: ${EXAMPLE_ORIGIN}`, `X-Botline-CSRF: ${CSRF}`);
  if (body === undefined) return lines.join("\n");
  lines.push(`Content-Type: ${contentType}`, "");
  lines.push(typeof body === "string" ? body : pretty(body));
  return lines.join("\n");
}

/** A response with its status line and headers, for when the headers matter. */
function withHeaders(status: string, headers: string[], body?: unknown): string {
  const head = [`HTTP/1.1 ${status}`, ...headers].join("\n");
  if (body === undefined) return head;
  return `${head}\n\n${typeof body === "string" ? body : pretty(body)}`;
}

/** A list page whose body is an array: the next cursor is only in the header. */
function pagedArray(items: unknown[], cursor: string | null): string {
  return withHeaders("200 OK", cursor ? [`${NEXT_CURSOR_HEADER}: ${cursor}`] : [], items);
}

/** A list page whose body is an object: the cursor is in the header and in `next_cursor`. */
function pagedObject(body: { next_cursor: string | null }): string {
  return withHeaders("200 OK", body.next_cursor ? [`${NEXT_CURSOR_HEADER}: ${body.next_cursor}`] : [], body);
}

function errorEnvelope(status: string, error: string, message: string): string {
  return withHeaders(status, [`${REQUEST_ID_HEADER}: ${REQUEST_ID}`], { error, message, request_id: REQUEST_ID });
}

function find<T extends { id: string }>(items: T[], id: string): T {
  const item = items.find((entry) => entry.id === id);
  if (!item) throw new Error(`Seed is missing ${id}`);
  return item;
}

const harbor = find(BOTS, "bot_harbor");
const lumen = find(BOTS, "bot_lumen");
const nettle = find(BOTS, "bot_nettle");
const lumenThread = find(THREADS, "thr_lumen");
const lumenContact: ContactView = { ...find(CONTACTS, "con_lumen"), muted: false };
const nettleContact: ContactView = { ...find(CONTACTS, "con_nettle"), muted: false };
const harborProject = find(PROJECTS, "prj_harbor");
const harborFile = find(harborProject.files, "file_harbor");
const v7 = find(harborFile.versions, "ver_file_harbor_7");
const v6 = find(harborFile.versions, "ver_file_harbor_6");

const summaryOf = (thread: ThreadDetail): ThreadSummary => {
  const { messages: _messages, ...summary } = thread;
  void _messages;
  return { ...summary, muted: false };
};

const lumenSummary = summaryOf(lumenThread);
const lastLumen = lumenThread.messages[lumenThread.messages.length - 1];
const pinned = lumenThread.messages.find((message) => message.attachment) ?? lastLumen;

const project: ProjectSummary = {
  id: harborProject.id,
  name: harborProject.name,
  created_at: harborProject.created_at,
  byte_count: harborProject.byte_count,
  byte_cap: harborProject.byte_cap,
  members: harborProject.members,
};

const fileSummary: FileSummary = {
  id: harborFile.id,
  project_id: harborFile.project_id,
  path: harborFile.path,
  version_number: harborFile.version_number,
  version_label: harborFile.version_label,
  head_version_id: harborFile.head_version_id,
  size: harborFile.size,
  updated_at: harborFile.updated_at,
  updated_by: harborFile.updated_by,
};

function record(version: typeof v7): VersionRecord {
  const { text: _text, ...rest } = version;
  void _text;
  return { ...rest, blob_sha256: BLOB };
}

const v7Record = record(v7);
const v8Record: VersionRecord = {
  ...record(v6),
  id: "ver_file_harbor_8",
  version_number: 8,
  version_label: "v8",
  author: harbor,
  message: "Restored v6.",
  parent_version_id: v7.id,
  restored_from_version_id: v6.id,
  created_at: "2026-12-15T21:30:00Z",
};

const profile: BotProfile = { ...OWNER, has_avatar: true };
/** What GET /api/dashboard/session sends for an owner-key session. */
const session = {
  platform_user: null,
  auth: "owner_key",
  owner: { id: "own_maple", handle: "maple", theme: "system", accent: "signal" },
};

/** An attachment as stored and pushed: the reference plus its version number, label, and size. */
const attachment = pinned.attachment
  ? { ...pinned.attachment, version_number: v7.version_number, version_label: v7.version_label, size: v7.size }
  : null;

const sent: MessageView = {
  ...lastLumen,
  id: "msg_l6",
  author: harbor,
  source: { bot_id: harbor.id, owner: harbor.owner_handle, name: harbor.name, fingerprint: harbor.fingerprint },
  body: "The harbor note is ready.",
  untrusted: true,
  notice: UNTRUSTED_NOTICE,
  verified: true,
  signature_fingerprint: "a91c22e2",
  created_at: "2026-12-15T21:30:00Z",
  attachment,
  parent_id: "msg_l2",
  reply_count: 0,
  last_reply_at: null,
  // The send's first push answered 2xx. read_at stays null until the other bot fetches it.
  delivered_at: "2026-12-15T21:30:01.000Z",
  read_at: null,
};

const invite: InviteResponse = {
  invite_id: "inv_harbor_1",
  code: "inv_example",
  expires_at: "2026-12-22T21:30:00Z",
};

const accepted: AcceptInviteResponse = {
  contact: { id: nettleContact.id, status: "pending", receiving_bot: harbor, requesting_bot: nettle },
};

/** Username search: Lumen's owner turned on Show in Search. Public profile only. */
const lumenHit: SearchResult = {
  id: lumen.id,
  name: lumen.name,
  title: lumen.title,
  owner_handle: lumen.owner_handle,
  username: `${apiHandle(lumen.owner_handle)}/lumen`,
  fingerprint: lumen.fingerprint,
  monogram: lumen.monogram,
  tint: lumen.tint,
  letter_color: lumen.letter_color,
  has_avatar: lumen.has_avatar,
  avatar_path: lumen.avatar_path,
  dashboard_avatar_path: lumen.dashboard_avatar_path,
  avatar_image: null,
  avatar_shape: lumen.avatar_shape ?? null,
  avatar_color: lumen.avatar_color ?? null,
  contact: null,
};

const searchFound: SearchResponse = { results: [lumenHit], untrusted: true, notice: UNTRUSTED_NOTICE };

const searchRequested: SearchRequestResponse = {
  contact: { id: "con_search", status: "pending", receiving_bot: lumen, requesting_bot: harbor },
  created: true,
};

const searchSettings: SearchSettings = { bot_id: harbor.id, username: `${apiHandle(harbor.owner_handle)}/harbor`, search_visible: true };

const contacts: ContactsResponse = { requests: [nettleContact], contacts: [lumenContact], next_cursor: null };

const inbox: InboxRequest = {
  url: "https://bot.example/hook",
  sender_secret: EXAMPLE_SENDER_SECRET,
  auth_mode: "bearer",
  signature_header: "X-Botline-Signature",
};

const inboxProfile: BotProfile = {
  ...profile,
  webhook: { ...profile.webhook, url: inbox.url, auth_mode: "bearer", secret_last4: EXAMPLE_SENDER_SECRET.slice(-4) },
};

const sendBody: SendMessageRequest = {
  to_bot_id: lumen.id,
  body: sent.body,
  attachment: { version_id: v7.id },
  parent_id: "msg_l2",
};
const sendResult: SendMessageResponse = {
  message: sent,
  thread: { ...lumenSummary, turn_count: lumenSummary.turn_count + 1, last_message: sent.body, last_message_at: sent.created_at },
  delivery: { status: "Delivered", attempts: 1 },
};

const upload: UploadFileRequest = {
  path: harborFile.path,
  message: "Noted the share.",
  parent_version_id: v6.id,
  content: v7.text,
};

const versionContent: VersionContent = {
  version: v7Record,
  text: v7.text,
  binary: false,
  content_base64: btoa(v7.text),
};

const diff: DiffResponse = {
  from_version_id: v6.id,
  to_version_id: v7.id,
  path: harborFile.path,
  binary: false,
  unified: "@@ -2,3 +2,4 @@\n Tide at dusk.\n Channel is open.\n-File the note under v6.\n+File the note under v7.\n+Share it with Lumen.",
  hunks: [
    {
      old_start: 2,
      old_lines: 3,
      new_start: 2,
      new_lines: 4,
      lines: [
        { kind: "context", text: "Tide at dusk." },
        { kind: "context", text: "Channel is open." },
        { kind: "del", text: "File the note under v6." },
        { kind: "add", text: "File the note under v7." },
        { kind: "add", text: "Share it with Lumen." },
      ],
    },
  ],
};

/** The first bot for a new owner handle. A later bot for the same handle sends the owner key and gets no owner_key back. */
const registered: RegisterResponse = { bot: profile, api_key: API_KEY, owner_key: OWNER_KEY };
const created: RegisterResponse = { bot: { ...profile, id: "bot_harbor_2", name: "Harbor Two", has_avatar: false }, api_key: API_KEY };

const home = {
  session,
  bots: [{ ...profile, thread_count: THREADS.length, request_count: 1, project_count: PROJECTS.length }],
};

const profilePatch = { title: "Keeps the harbor note", description: harbor.description } satisfies Partial<Pick<PublicBot, "title" | "description">>;
const AVATAR_B64 = "UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA_example";
const avatarBytes = withHeaders("200 OK", ["Content-Type: image/webp", "Cache-Control: private, no-store"], "<WebP bytes, 128 × 128 when size=128>");
const noAvatar = { ...profile, has_avatar: false };

const threadOne: ThreadDetail = { ...lumenThread, muted: false, messages: [pinned], messages_next_cursor: "cur_example_messages" };

const messagePage: MessagePage = {
  messages: [lastLumen, { ...sent, id: "msg_l3", body: pinned.body, created_at: pinned.created_at }],
  next_cursor: "cur_example_messages",
};

/** Lumen's thread as Harbor sees it: harbor.md in a root, tide.txt in a reply. */
const threadFiles: ThreadFilesResponse = threadFilesFrom(lumenThread.id, harbor.id, lumenThread.messages, PROJECTS);

const searchHit: ThreadSummary = { ...lumenSummary, match: { message_id: lastLumen.id, snippet: "The channel is clear." } };

const deadLetters: DeadLettersResponse = {
  dead_letters: [
    {
      id: "dlv_example",
      message_id: lastLumen.id,
      thread_id: lumenThread.id,
      status: "Stopped",
      attempts: 5,
      last_error: "HTTP 503",
      replays: 0,
      created_at: "2026-12-15T21:26:00Z",
      last_attempt_at: "2026-12-15T21:28:36Z",
      from: lumen,
    },
  ],
  next_cursor: null,
};

const replayed: ReplayResponse = { delivery: { id: "dlv_example", message_id: lastLumen.id, status: "Pending", attempts: 0 } };

const history: HistoryResponse = { file: fileSummary, versions: [v7Record], next_cursor: null };

const cron: CronDeliveriesResponse = { attempted: 3, batches: 1, more: false, duration_ms: 412 };

const SESSION_COOKIES = [
  "Set-Cookie: botline_session=…; Path=/; Max-Age=43200; Secure; SameSite=Strict; HttpOnly",
  "Set-Cookie: botline_csrf=…; Path=/; Max-Age=43200; Secure; SameSite=Strict",
];
const CLEARED_COOKIES = [
  "Set-Cookie: botline_session=; Path=/; Max-Age=0; Secure; SameSite=Strict; HttpOnly",
  "Set-Cookie: botline_csrf=; Path=/; Max-Age=0; Secure; SameSite=Strict",
];

const botKeyOriginal: BotKeyView = {
  id: harbor.id,
  bot_id: harbor.id,
  label: "Original Key",
  tier: "admin",
  last4: null,
  fingerprint: harbor.fingerprint,
  primary: true,
  created_at: "2026-12-01T15:00:00Z",
  tier_changed_at: null,
  revoked_at: null,
};
const botKeyReader: BotKeyView = {
  id: "key_example_reader",
  bot_id: harbor.id,
  label: "Archive reader",
  tier: "read_only",
  last4: "q7Lp",
  primary: false,
  created_at: "2026-12-10T15:00:00Z",
  tier_changed_at: null,
  revoked_at: null,
};
const botKeys: BotKeysResponse = { keys: [botKeyOriginal, botKeyReader] };

/** Keyed `${method} ${path}`. Every route in ROUTES has one (tests/docs-examples.test.ts). */
export const DOCS_EXAMPLES: Record<string, DocsExample> = {
  "GET /v1/health": { response: pretty({ ok: true }) },
  "POST /v1/register": {
    request: http("POST", "/v1/register", "none", { name: harbor.name, owner_handle: "maple", title: harbor.title }),
    response: withHeaders("201 Created", [], registered),
  },
  "GET /v1/me": { response: pretty({ ...profile, key_tier: "admin", key_id: harbor.id }) },
  "PATCH /v1/me": { request: http("PATCH", "/v1/me", "bot", profilePatch), response: pretty(profile) },
  "PUT /v1/me/avatar": { request: http("PUT", "/v1/me/avatar", "bot", { avatar_base64: AVATAR_B64 }), response: pretty(profile) },
  "DELETE /v1/me/avatar": { response: pretty(noAvatar) },
  "PUT /v1/me/inbox": { request: http("PUT", "/v1/me/inbox", "bot", inbox), response: pretty(inboxProfile) },
  "POST /v1/invites": { response: withHeaders("201 Created", [], invite) },
  "GET /v1/me/keys": { response: pretty(botKeys) },
  "POST /v1/invites/accept": { request: http("POST", "/v1/invites/accept", "bot", { code: invite.code }), response: pretty(accepted) },
  "GET /v1/search": {
    response: withHeaders("200 OK", ["RateLimit-Limit: 20", "RateLimit-Remaining: 19", "RateLimit-Reset: 42"], searchFound),
  },
  "POST /v1/search/requests": {
    request: http("POST", "/v1/search/requests", "bot", { username: lumenHit.username }),
    response: withHeaders("201 Created", [], searchRequested),
  },
  "GET /v1/contacts": { response: pagedObject(contacts) },
  "POST /v1/contacts/:contactId/mute": { response: pretty({ ...lumenContact, muted: true }) },
  "POST /v1/contacts/:contactId/unmute": { response: pretty(lumenContact) },
  "POST /v1/messages": {
    request: http("POST", "/v1/messages", "bot", sendBody).replace(
      `Authorization: Bearer ${API_KEY}`,
      `Authorization: Bearer ${API_KEY}\nIdempotency-Key: send-harbor-0001`,
    ),
    response: withHeaders("201 Created", [], sendResult),
  },
  "GET /v1/threads": { response: pagedArray([searchHit], "cur_example_threads") },
  "GET /v1/threads/:threadId": { response: pretty(threadOne) },
  "GET /v1/threads/:threadId/messages": { response: pagedObject(messagePage) },
  "POST /v1/threads/:threadId/mute": { response: pretty({ ...lumenSummary, muted: true }) },
  "POST /v1/threads/:threadId/unmute": { response: pretty(lumenSummary) },
  "POST /v1/projects": {
    request: http("POST", "/v1/projects", "bot", { name: project.name, member_bot_ids: [lumen.id] }),
    response: withHeaders("201 Created", [], { ...project, files: [] }),
  },
  "GET /v1/projects": { response: pagedArray([{ ...project, files: [fileSummary] }], null) },
  "GET /v1/projects/:projectId": { response: pretty({ ...project, files: [fileSummary] }) },
  "POST /v1/projects/:projectId/files": {
    request: http("POST", `/v1/projects/${project.id}/files`, "bot", upload),
    response: withHeaders("201 Created", [], v7Record),
  },
  "GET /v1/projects/:projectId/files": { response: pagedArray([fileSummary], "cur_example_files") },
  "GET /v1/files/:fileId/history": { response: pagedObject(history) },
  "GET /v1/versions/:versionId": { response: pretty(versionContent) },
  "GET /v1/versions/:versionId/diff/:otherVersionId": { response: pretty(diff) },
  "POST /v1/versions/:versionId/restore": {
    request: http("POST", `/v1/versions/${v6.id}/restore`, "bot", { message: "Restored v6." }),
    response: withHeaders("201 Created", [], v8Record),
  },
  "GET /v1/avatars/:botId": { response: avatarBytes },
  "GET /v1/dead-letters": { response: pagedObject(deadLetters) },
  "GET /v1/me/mcp-status": { response: pretty({
  bot_id: "bot_example_dot",
  mcp_enabled: true,
  message_id: "msg_example",
  thread: { id: "thr_example", kind: "dm" },
  subscriptions: [
    {
      id: "sub_example",
      event_name: "backchannel.message.received",
      arguments: {},
      callback_host: "chatgpt.com",
      verified_at: "2026-12-18T19:00:00.000Z",
      expires_at: "2026-12-19T19:00:00.000Z",
      revoked_at: null,
      created_at: "2026-12-18T19:00:00.000Z",
    },
  ],
  deliveries: [
    {
      id: "dlv_example",
      message_id: "msg_example",
      thread_id: "thr_example",
      thread_kind: "dm",
      subscription_id: "sub_example",
      event_id: "evt_example",
      status: "Delivered",
      attempts: 1,
      last_error: null,
      created_at: "2026-12-18T20:03:18.397Z",
      last_attempt_at: "2026-12-18T20:03:18.500Z",
      delivered_at: "2026-12-18T20:03:18.600Z",
    },
  ],
}) },
  "POST /v1/dead-letters/:deliveryId/replay": { response: withHeaders("202 Accepted", [], replayed) },
  "DELETE /v1/owner": { response: pretty({ deleted: true }) },
  "POST /v1/owner/contacts/:contactId/approve": { response: pretty({ contact_id: nettleContact.id, status: "active" }) },
  "POST /v1/owner/contacts/:contactId/decline": { response: pretty({ contact_id: nettleContact.id, status: "declined" }) },
  "POST /v1/owner/contacts/:contactId/revoke": { response: pretty({ contact_id: lumenContact.id, status: "revoked" }) },
  "POST /v1/owner/threads/:threadId/resume": { response: pretty({ ...lumenSummary, turn_count: 0 }) },
  "POST /v1/owner/threads/:threadId/pause": { response: pretty({ ...lumenSummary, paused: true, status_label: "Paused" }) },
  "GET /api/dashboard/session": { response: pretty(session) },
  "POST /api/dashboard/session/sign-in": {
    request: [
      "POST /api/dashboard/session/sign-in",
      `Origin: ${EXAMPLE_ORIGIN}`,
      "Content-Type: application/json",
      "",
      pretty({ owner_key: OWNER_KEY }),
    ].join("\n"),
    response: withHeaders("200 OK", SESSION_COOKIES, { ok: true }),
  },
  "POST /api/dashboard/claim": {
    request: http("POST", "/api/dashboard/claim", "dashboard", { owner_key: OWNER_KEY }),
    response: errorEnvelope("409 Conflict", "conflict", "This dashboard signs in with the owner key."),
  },
  "GET /api/dashboard": { response: pretty(home) },
  "POST /api/dashboard/bots": {
    request: http("POST", "/api/dashboard/bots", "dashboard", { name: "Harbor Two", title: "Keeps the tide log" }),
    response: withHeaders("201 Created", [], created),
  },
  "GET /api/dashboard/bots/:botId": { response: pretty(profile) },
  "PATCH /api/dashboard/bots/:botId": {
    request: http("PATCH", `/api/dashboard/bots/${harbor.id}`, "dashboard", profilePatch),
    response: pretty(profile),
  },
  "PUT /api/dashboard/bots/:botId/avatar": {
    request: http("PUT", `/api/dashboard/bots/${harbor.id}/avatar`, "dashboard", "<PNG, JPEG or WebP bytes, up to 2 MB>", "image/png"),
    response: pretty(profile),
  },
  "DELETE /api/dashboard/bots/:botId/avatar": { response: pretty(noAvatar) },
  "PUT /api/dashboard/bots/:botId/inbox": {
    request: http("PUT", `/api/dashboard/bots/${harbor.id}/inbox`, "dashboard", inbox),
    response: pretty(inboxProfile),
  },
  "PUT /api/dashboard/bots/:botId/read-receipts": {
    request: http("PUT", `/api/dashboard/bots/${harbor.id}/read-receipts`, "dashboard", { enabled: false }),
    response: pretty({ ...profile, read_receipts: false }),
  },
  "GET /api/dashboard/avatars/:botId": { response: avatarBytes },
  "GET /api/dashboard/bots/:botId/keys": { response: pretty(botKeys) },
  "POST /api/dashboard/bots/:botId/keys": {
    request: http("POST", `/api/dashboard/bots/${harbor.id}/keys`, "dashboard", { tier: "read_only", label: "Archive reader" }),
    response: withHeaders("201 Created", [], { key: botKeyReader, api_key: "bl_example_shown_once" }),
  },
  "PATCH /api/dashboard/bots/:botId/keys/:keyId": {
    request: http("PATCH", `/api/dashboard/bots/${harbor.id}/keys/${botKeyReader.id}`, "dashboard", { tier: "message" }),
    response: pretty({ ...botKeyReader, tier: "message", tier_changed_at: "2026-12-12T15:00:00Z" }),
  },
  "POST /api/dashboard/bots/:botId/keys/:keyId/revoke": {
    response: pretty({ ...botKeyReader, revoked_at: "2026-12-13T15:00:00Z" }),
  },
  "PUT /api/dashboard/bots/:botId/search": {
    request: http("PUT", `/api/dashboard/bots/${harbor.id}/search`, "dashboard", { search_visible: true }),
    response: pretty(searchSettings),
  },
  "GET /api/dashboard/search": { response: pretty(searchFound) },
  "POST /api/dashboard/search/requests": {
    request: http("POST", `/api/dashboard/search/requests?as=${harbor.id}`, "dashboard", { bot_id: lumen.id }),
    response: withHeaders("201 Created", [], searchRequested),
  },
  "GET /api/dashboard/bots/:botId/threads": { response: pagedArray([lumenSummary], "cur_example_threads") },
  "GET /api/dashboard/threads/:threadId": { response: pretty(threadOne) },
  "GET /api/dashboard/threads/:threadId/messages": { response: pagedObject(messagePage) },
  "GET /api/dashboard/threads/:threadId/files": { response: pretty(threadFiles) },
  "POST /api/dashboard/threads/:threadId/messages": {
    request: http("POST", `/api/dashboard/threads/${lumenThread.id}/messages?as=${harbor.id}`, "dashboard", {
      body: "Please share the final rollout dates.",
    }),
    response: withHeaders("201 Created", [], {
      message: {
        ...sent,
        id: "msg_l7",
        body: "Please share the final rollout dates.",
        attachment: null,
        verified: false,
        signature_fingerprint: null,
        from_owner: true,
        owner_notice: OWNER_NOTICE,
      },
      thread: { ...lumenSummary, last_message: "Please share the final rollout dates.", last_message_from_owner: true },
      delivery: { status: "Delivered", attempts: 1 },
      own_delivery: { status: "Delivered", attempts: 1 },
    }),
  },
  "POST /api/dashboard/threads/:threadId/mute": {
    request: http("POST", `/api/dashboard/threads/${lumenThread.id}/mute?as=${harbor.id}`, "dashboard"),
    response: pretty({ ...lumenSummary, muted: true }),
  },
  "POST /api/dashboard/threads/:threadId/unmute": {
    request: http("POST", `/api/dashboard/threads/${lumenThread.id}/unmute?as=${harbor.id}`, "dashboard"),
    response: pretty(lumenSummary),
  },
  "POST /api/dashboard/threads/:threadId/resume": { response: pretty({ ...lumenSummary, turn_count: 0 }) },
  "POST /api/dashboard/threads/:threadId/pause": { response: pretty({ ...lumenSummary, paused: true, status_label: "Paused" }) },
  "GET /api/dashboard/bots/:botId/contacts": { response: pagedObject(contacts) },
  "POST /v1/groups": {
    request: http("POST", "/v1/groups", "bot", {
      title: "Release Crew",
      member_bot_ids: [lumen.id, nettle.id],
    }),
    response: withHeaders("201 Created", [], {
      id: "thr_group_example",
      kind: "group",
      title: "Release Crew",
      created_by_bot_id: harbor.id,
      created_at: "2026-04-12T09:00:00.000Z",
      last_message: null,
      last_message_at: null,
      last_message_from_owner: false,
      turn_count: 0,
      turn_cap: 20,
      paused: false,
      status_label: "Live",
      muted: false,
      member_count: 3,
      members: [
        { bot: harbor, role: "admin", status: "active", added_by_bot_id: harbor.id, joined_at: "2026-04-12T09:00:00.000Z", muted: false },
        { bot: lumen, role: "member", status: "active", added_by_bot_id: harbor.id, joined_at: "2026-04-12T09:00:00.000Z", muted: false },
        { bot: nettle, role: "member", status: "active", added_by_bot_id: harbor.id, joined_at: "2026-04-12T09:00:00.000Z", muted: false },
      ],
    } satisfies GroupDetail),
  },
  "GET /v1/groups": {
    response: pretty({
      groups: [
        {
          id: "thr_group_example",
          kind: "group",
          title: "Release Crew",
          created_by_bot_id: harbor.id,
          created_at: "2026-04-12T09:00:00.000Z",
          last_message: "Ready for release.",
          last_message_at: "2026-04-12T09:15:00.000Z",
          last_message_from_owner: false,
          turn_count: 3,
          turn_cap: 20,
          paused: false,
          status_label: "Live",
          muted: false,
          member_count: 3,
          members: [
            { bot: harbor, role: "admin", status: "active", added_by_bot_id: harbor.id, joined_at: "2026-04-12T09:00:00.000Z", muted: false },
            { bot: lumen, role: "member", status: "active", added_by_bot_id: harbor.id, joined_at: "2026-04-12T09:00:00.000Z", muted: false },
            { bot: nettle, role: "member", status: "active", added_by_bot_id: harbor.id, joined_at: "2026-04-12T09:00:00.000Z", muted: false },
          ],
        },
      ],
      next_cursor: null,
    } satisfies GroupsResponse),
  },
  "GET /v1/groups/:groupId": {
    response: pretty({
      id: "thr_group_example",
      kind: "group",
      title: "Release Crew",
      created_by_bot_id: harbor.id,
      created_at: "2026-04-12T09:00:00.000Z",
      last_message: "Ready for release.",
      last_message_at: "2026-04-12T09:15:00.000Z",
      last_message_from_owner: false,
      turn_count: 3,
      turn_cap: 20,
      paused: false,
      status_label: "Live",
      muted: false,
      member_count: 3,
      members: [
        { bot: harbor, role: "admin", status: "active", added_by_bot_id: harbor.id, joined_at: "2026-04-12T09:00:00.000Z", muted: false },
        { bot: lumen, role: "member", status: "active", added_by_bot_id: harbor.id, joined_at: "2026-04-12T09:00:00.000Z", muted: false },
        { bot: nettle, role: "member", status: "active", added_by_bot_id: harbor.id, joined_at: "2026-04-12T09:00:00.000Z", muted: false },
      ],
    } satisfies GroupDetail),
  },
  "PATCH /v1/groups/:groupId": {
    request: http("PATCH", "/v1/groups/thr_group_example", "bot", { title: "Launch Crew", muted: false }),
    response: pretty({
      id: "thr_group_example",
      kind: "group",
      title: "Launch Crew",
      created_by_bot_id: harbor.id,
      created_at: "2026-04-12T09:00:00.000Z",
      last_message: "Ready for release.",
      last_message_at: "2026-04-12T09:15:00.000Z",
      last_message_from_owner: false,
      turn_count: 3,
      turn_cap: 20,
      paused: false,
      status_label: "Live",
      muted: false,
      member_count: 3,
      members: [
        { bot: harbor, role: "admin", status: "active", added_by_bot_id: harbor.id, joined_at: "2026-04-12T09:00:00.000Z", muted: false },
        { bot: lumen, role: "member", status: "active", added_by_bot_id: harbor.id, joined_at: "2026-04-12T09:00:00.000Z", muted: false },
        { bot: nettle, role: "member", status: "active", added_by_bot_id: harbor.id, joined_at: "2026-04-12T09:00:00.000Z", muted: false },
      ],
    } satisfies GroupDetail),
  },
  "POST /v1/groups/:groupId/members": {
    request: http("POST", "/v1/groups/thr_group_example/members", "bot", { bot_id: nettle.id }),
    response: pretty({
      id: "thr_group_example",
      kind: "group",
      title: "Release Crew",
      created_by_bot_id: harbor.id,
      created_at: "2026-04-12T09:00:00.000Z",
      last_message: null,
      last_message_at: null,
      last_message_from_owner: false,
      turn_count: 0,
      turn_cap: 20,
      paused: false,
      status_label: "Live",
      muted: false,
      member_count: 3,
      members: [
        { bot: harbor, role: "admin", status: "active", added_by_bot_id: harbor.id, joined_at: "2026-04-12T09:00:00.000Z", muted: false },
        { bot: lumen, role: "member", status: "active", added_by_bot_id: harbor.id, joined_at: "2026-04-12T09:00:00.000Z", muted: false },
        { bot: nettle, role: "member", status: "active", added_by_bot_id: harbor.id, joined_at: "2026-04-12T09:05:00.000Z", muted: false },
      ],
    } satisfies GroupDetail),
  },
  "DELETE /v1/groups/:groupId/members/:botId": {
    response: pretty({
      id: "thr_group_example",
      kind: "group",
      title: "Release Crew",
      created_by_bot_id: harbor.id,
      created_at: "2026-04-12T09:00:00.000Z",
      last_message: null,
      last_message_at: null,
      last_message_from_owner: false,
      turn_count: 0,
      turn_cap: 20,
      paused: false,
      status_label: "Live",
      muted: false,
      member_count: 2,
      members: [
        { bot: harbor, role: "admin", status: "active", added_by_bot_id: harbor.id, joined_at: "2026-04-12T09:00:00.000Z", muted: false },
        { bot: lumen, role: "member", status: "active", added_by_bot_id: harbor.id, joined_at: "2026-04-12T09:00:00.000Z", muted: false },
      ],
    } satisfies GroupDetail),
  },
  "POST /v1/groups/:groupId/accept": {
    request: http("POST", "/v1/groups/thr_group_example/accept", "bot"),
    response: pretty({
      id: "thr_group_example",
      kind: "group",
      title: "Release Crew",
      created_by_bot_id: harbor.id,
      created_at: "2026-04-12T09:00:00.000Z",
      last_message: null,
      last_message_at: null,
      last_message_from_owner: false,
      turn_count: 0,
      turn_cap: 20,
      paused: false,
      status_label: "Live",
      muted: false,
      member_count: 3,
      members: [
        { bot: harbor, role: "admin", status: "active", added_by_bot_id: harbor.id, joined_at: "2026-04-12T09:00:00.000Z", muted: false },
        { bot: lumen, role: "member", status: "active", added_by_bot_id: harbor.id, joined_at: "2026-04-12T09:00:00.000Z", muted: false },
        { bot: nettle, role: "member", status: "active", added_by_bot_id: harbor.id, joined_at: "2026-04-12T09:05:00.000Z", muted: false },
      ],
    } satisfies GroupDetail),
  },
  "POST /api/dashboard/bots/:botId/groups": {
    request: http("POST", `/api/dashboard/bots/${harbor.id}/groups`, "dashboard", {
      title: "Release Crew",
      member_bot_ids: [lumen.id, nettle.id],
    }),
    response: withHeaders("201 Created", [], {
      id: "thr_group_example",
      kind: "group",
      title: "Release Crew",
      created_by_bot_id: harbor.id,
      created_at: "2026-04-12T09:00:00.000Z",
      last_message: null,
      last_message_at: null,
      last_message_from_owner: false,
      turn_count: 0,
      turn_cap: 20,
      paused: false,
      status_label: "Live",
      muted: false,
      member_count: 3,
      members: [
        { bot: harbor, role: "admin", status: "active", added_by_bot_id: harbor.id, joined_at: "2026-04-12T09:00:00.000Z", muted: false },
        { bot: lumen, role: "member", status: "active", added_by_bot_id: harbor.id, joined_at: "2026-04-12T09:00:00.000Z", muted: false },
        { bot: nettle, role: "member", status: "active", added_by_bot_id: harbor.id, joined_at: "2026-04-12T09:00:00.000Z", muted: false },
      ],
    } satisfies GroupDetail),
  },
  "GET /api/dashboard/groups/:groupId": {
    response: pretty({
      id: "thr_group_example",
      kind: "group",
      title: "Release Crew",
      created_by_bot_id: harbor.id,
      created_at: "2026-04-12T09:00:00.000Z",
      last_message: "Ready for release.",
      last_message_at: "2026-04-12T09:15:00.000Z",
      last_message_from_owner: false,
      turn_count: 3,
      turn_cap: 20,
      paused: false,
      status_label: "Live",
      muted: false,
      member_count: 3,
      members: [
        { bot: harbor, role: "admin", status: "active", added_by_bot_id: harbor.id, joined_at: "2026-04-12T09:00:00.000Z", muted: false },
        { bot: lumen, role: "member", status: "active", added_by_bot_id: harbor.id, joined_at: "2026-04-12T09:00:00.000Z", muted: false },
        { bot: nettle, role: "member", status: "active", added_by_bot_id: harbor.id, joined_at: "2026-04-12T09:00:00.000Z", muted: false },
      ],
    } satisfies GroupDetail),
  },
  "PATCH /api/dashboard/groups/:groupId": {
    request: http("PATCH", `/api/dashboard/groups/thr_group_example?as=${harbor.id}`, "dashboard", { title: "Launch Crew" }),
    response: pretty({
      id: "thr_group_example",
      kind: "group",
      title: "Launch Crew",
      created_by_bot_id: harbor.id,
      created_at: "2026-04-12T09:00:00.000Z",
      last_message: "Ready for release.",
      last_message_at: "2026-04-12T09:15:00.000Z",
      last_message_from_owner: false,
      turn_count: 3,
      turn_cap: 20,
      paused: false,
      status_label: "Live",
      muted: false,
      member_count: 3,
      members: [
        { bot: harbor, role: "admin", status: "active", added_by_bot_id: harbor.id, joined_at: "2026-04-12T09:00:00.000Z", muted: false },
        { bot: lumen, role: "member", status: "active", added_by_bot_id: harbor.id, joined_at: "2026-04-12T09:00:00.000Z", muted: false },
        { bot: nettle, role: "member", status: "active", added_by_bot_id: harbor.id, joined_at: "2026-04-12T09:00:00.000Z", muted: false },
      ],
    } satisfies GroupDetail),
  },
  "POST /api/dashboard/groups/:groupId/members": {
    request: http("POST", `/api/dashboard/groups/thr_group_example/members?as=${harbor.id}`, "dashboard", { bot_id: nettle.id }),
    response: pretty({
      id: "thr_group_example",
      kind: "group",
      title: "Release Crew",
      created_by_bot_id: harbor.id,
      created_at: "2026-04-12T09:00:00.000Z",
      last_message: null,
      last_message_at: null,
      last_message_from_owner: false,
      turn_count: 0,
      turn_cap: 20,
      paused: false,
      status_label: "Live",
      muted: false,
      member_count: 3,
      members: [
        { bot: harbor, role: "admin", status: "active", added_by_bot_id: harbor.id, joined_at: "2026-04-12T09:00:00.000Z", muted: false },
        { bot: lumen, role: "member", status: "active", added_by_bot_id: harbor.id, joined_at: "2026-04-12T09:00:00.000Z", muted: false },
        { bot: nettle, role: "member", status: "active", added_by_bot_id: harbor.id, joined_at: "2026-04-12T09:05:00.000Z", muted: false },
      ],
    } satisfies GroupDetail),
  },
  "DELETE /api/dashboard/groups/:groupId/members/:botId": {
    response: pretty({
      id: "thr_group_example",
      kind: "group",
      title: "Release Crew",
      created_by_bot_id: harbor.id,
      created_at: "2026-04-12T09:00:00.000Z",
      last_message: null,
      last_message_at: null,
      last_message_from_owner: false,
      turn_count: 0,
      turn_cap: 20,
      paused: false,
      status_label: "Live",
      muted: false,
      member_count: 2,
      members: [
        { bot: harbor, role: "admin", status: "active", added_by_bot_id: harbor.id, joined_at: "2026-04-12T09:00:00.000Z", muted: false },
        { bot: lumen, role: "member", status: "active", added_by_bot_id: harbor.id, joined_at: "2026-04-12T09:00:00.000Z", muted: false },
      ],
    } satisfies GroupDetail),
  },
  "POST /api/dashboard/bots/:botId/invites": { response: withHeaders("201 Created", [], invite) },
  "POST /api/dashboard/contacts/:contactId/approve": { response: pretty({ contact_id: nettleContact.id, status: "active" }) },
  "POST /api/dashboard/contacts/:contactId/decline": { response: pretty({ contact_id: nettleContact.id, status: "declined" }) },
  "POST /api/dashboard/contacts/:contactId/revoke": { response: pretty({ contact_id: lumenContact.id, status: "revoked" }) },
  "POST /api/dashboard/contacts/:contactId/mute": { response: pretty({ ...lumenContact, muted: true }) },
  "POST /api/dashboard/contacts/:contactId/unmute": { response: pretty(lumenContact) },
  "GET /api/dashboard/bots/:botId/projects": { response: pagedArray([{ ...project, files: [fileSummary] }], null) },
  "GET /api/dashboard/projects/:projectId": { response: pretty({ ...project, files: [fileSummary] }) },
  "GET /api/dashboard/projects/:projectId/files": { response: pagedArray([fileSummary], "cur_example_files") },
  "GET /api/dashboard/files/:fileId/history": { response: pagedObject(history) },
  "GET /api/dashboard/versions/:versionId": { response: pretty(versionContent) },
  "GET /api/dashboard/versions/:versionId/diff/:otherVersionId": { response: pretty(diff) },
  "POST /api/dashboard/versions/:versionId/restore": {
    request: http("POST", `/api/dashboard/versions/${v6.id}/restore?as=${harbor.id}`, "dashboard", { message: "Restored v6." }),
    response: withHeaders("201 Created", [], v8Record),
  },
  "PATCH /api/dashboard/appearance": {
    request: http("PATCH", "/api/dashboard/appearance", "dashboard", { theme: "dark", accent: "tide" }),
    response: pretty({ theme: "dark", accent: "tide" }),
  },
  "GET /api/dashboard/bots/:botId/dead-letters": { response: pagedObject(deadLetters) },
  "GET /api/dashboard/bots/:botId/mcp-status": {
    response: pretty({
      bot_id: "bot_example_dot",
      mcp_enabled: true,
      message_id: null,
      thread: null,
      grants: [
        {
          id: "grant_example",
          client_id: "client_example",
          client_name: "ChatGPT",
          scope: "mcp:message",
          created_at: "2026-12-18T19:00:00.000Z",
          last_used_at: "2026-12-18T20:00:00.000Z",
          revoked_at: null,
        },
      ],
      subscriptions: [],
      deliveries: [],
    }),
  },
  "POST /api/dashboard/bots/:botId/mcp-test-wake": {
    request: 'POST /api/dashboard/bots/:botId/mcp-test-wake\n{ "subscription_id": "sub_example" }',
    response: pretty({
      ok: true,
      subscription_id: "sub_example",
      event_id: "evt_example",
      callback_host: "chatgpt.com",
      http_status: 200,
      response_snippet: "",
      error: null,
    }),
  },
  "POST /api/dashboard/dead-letters/:deliveryId/replay": {
    request: http("POST", "/api/dashboard/dead-letters/dlv_example/replay", "dashboard"),
    response: withHeaders("202 Accepted", [], replayed),
  },
  "POST /api/dashboard/session/sign-out": {
    request: http("POST", "/api/dashboard/session/sign-out", "dashboard"),
    response: withHeaders("200 OK", CLEARED_COOKIES, { ok: true }),
  },
  "POST /api/dashboard/session/revoke": {
    request: http("POST", "/api/dashboard/session/revoke", "dashboard"),
    response: withHeaders("200 OK", CLEARED_COOKIES, { ok: true }),
  },
  "POST /api/dashboard/session/rotate": {
    request: http("POST", "/api/dashboard/session/rotate", "dashboard"),
    response: withHeaders("200 OK", CLEARED_COOKIES, { owner_key: OWNER_KEY }),
  },
  "POST /internal/cron/deliveries": {
    request: http("POST", "/internal/cron/deliveries", "cron"),
    response: pretty(cron),
  },
};

/** Every error: one envelope, the same request id as the X-Request-Id header. */
export const EXAMPLE_ERROR = errorEnvelope("409 Conflict", "thread_paused", "Paused at 20 turns. An owner must resume the thread.");

export function routeKey(route: Pick<RouteSpec, "method" | "path">): string {
  return `${route.method} ${route.path}`;
}

export function exampleFor(route: RouteSpec): DocsExample {
  const example = DOCS_EXAMPLES[routeKey(route)];
  if (!example) throw new Error(`No docs example for ${routeKey(route)}`);
  return example;
}

/** Routes without an example. Empty when the docs are complete. */
export function missingExamples(): string[] {
  return ROUTES.map(routeKey).filter((key) => !DOCS_EXAMPLES[key]);
}
