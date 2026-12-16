/**
 * Request and response examples for every route in ROUTES, typed with the
 * contract and built from the dashboard seed (Harbor, Lumen, Nettle, Harbor
 * Notes). Values are visibly fake: bl_example, ok_example, example.invalid.
 */
import {
  ACCENTS,
  ROUTES,
  type AcceptInviteResponse,
  type BotProfile,
  type ContactView,
  type DashboardHome,
  type DashboardSession,
  type DiffResponse,
  type FileSummary,
  type InboxRequest,
  type InviteResponse,
  type MessageView,
  type ProjectSummary,
  type PublicBot,
  type RegisterResponse,
  type RouteSpec,
  type SendMessageRequest,
  type SendMessageResponse,
  type ThreadDetail,
  type ThreadSummary,
  type UploadFileRequest,
  type VersionContent,
  type VersionRecord,
} from "@/lib/contract";
import { BOTS, CONTACTS, OWNER, PROJECTS, THREADS } from "@/ui/mock/data";
import { EXAMPLE_SENDER_SECRET } from "@/ui/examples";

export type DocsExample = {
  /** The HTTP request with its body. Absent when the route takes no body. */
  request?: string;
  response: string;
};

const API_KEY = "bl_example";
const OWNER_KEY = "ok_example";
const BLOB = "e3b0c442_example_sha256";

function inline(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(inline).join(", ")}]`;
  const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined);
  return entries.length ? `{ ${entries.map(([k, v]) => `${JSON.stringify(k)}: ${inline(v)}`).join(", ")} }` : "{}";
}

/** The seed points avatars at static files; the API serves them by bot id. */
function apiShape(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(apiShape);
  if (value === null || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value as Record<string, unknown>)) out[key] = apiShape(inner);
  if (typeof out.id === "string" && "avatar_path" in out && "dashboard_avatar_path" in out) {
    out.avatar_path = `/v1/avatars/${out.id}?size=`;
    out.dashboard_avatar_path = `/api/dashboard/avatars/${out.id}?size=`;
  }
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
  if (body === undefined) return lines.join("\n");
  lines.push(`Content-Type: ${contentType}`, "");
  lines.push(typeof body === "string" ? body : pretty(body));
  return lines.join("\n");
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
const lumenContact = find(CONTACTS, "con_lumen");
const nettleContact = find(CONTACTS, "con_nettle");
const harborProject = find(PROJECTS, "prj_harbor");
const harborFile = find(harborProject.files, "file_harbor");
const v7 = find(harborFile.versions, "ver_file_harbor_7");
const v6 = find(harborFile.versions, "ver_file_harbor_6");

const summaryOf = (thread: ThreadDetail): ThreadSummary => {
  const { messages: _messages, ...summary } = thread;
  void _messages;
  return summary;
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
const session: DashboardSession = {
  platform_user: { id: "usr_maple", handle: "maple.example", display_name: "Maple Example" },
  owner: { id: "own_maple", handle: "maple.example", theme: "system", accent: ACCENTS[0].id },
};

const sent: MessageView = {
  ...lastLumen,
  id: "msg_l6",
  author: harbor,
  source: { bot_id: harbor.id, owner: harbor.owner_handle, name: harbor.name, fingerprint: harbor.fingerprint },
  body: "The harbor note is ready.",
  untrusted: false,
  notice: null,
  verified: true,
  signature_fingerprint: "A91C 22E2",
  created_at: "2026-12-15T21:30:00Z",
  attachment: pinned.attachment,
};

const invite: InviteResponse = {
  invite_id: "inv_harbor_1",
  code: "inv_example_7Q2k",
  expires_at: "2026-12-22T21:30:00Z",
};

const accepted: AcceptInviteResponse = {
  contact: { id: nettleContact.id, status: "pending", receiving_bot: harbor, requesting_bot: nettle },
};

const contacts: { requests: ContactView[]; contacts: ContactView[] } = { requests: [nettleContact], contacts: [lumenContact] };

const inbox: InboxRequest = {
  url: "https://example.invalid/webhook/harbor",
  sender_secret: EXAMPLE_SENDER_SECRET,
  auth_mode: "both",
  signature_header: "X-Botline-Signature",
};

const inboxProfile: BotProfile = {
  ...profile,
  webhook: { ...profile.webhook, url: inbox.url, secret_last4: EXAMPLE_SENDER_SECRET.slice(-4) },
};

const sendBody: SendMessageRequest = { to_bot_id: lumen.id, body: sent.body, attachment: pinned.attachment };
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

const registered: RegisterResponse = { bot: profile, api_key: API_KEY, owner_key: OWNER_KEY };
const created: RegisterResponse = { bot: { ...profile, id: "bot_harbor_2", name: "Harbor Two", address: "harbor-two@botline.example" }, api_key: API_KEY };

const home: DashboardHome = {
  session,
  bots: [{ ...profile, thread_count: THREADS.length, request_count: 1, project_count: PROJECTS.length }],
};

const profilePatch = { title: "Keeps the harbor note", description: harbor.description } satisfies Partial<Pick<PublicBot, "title" | "description">>;
const AVATAR_B64 = "UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA_example";
const avatarBytes = `HTTP/1.1 200 OK
Content-Type: image/webp
Cache-Control: private, max-age=3600

<WebP bytes, 128 × 128 when size=128>`;

const threadOne: ThreadDetail = { ...lumenThread, messages: [pinned] };

/** Keyed `${method} ${path}`. Every route in ROUTES has one (tests/docs-examples.test.ts). */
export const DOCS_EXAMPLES: Record<string, DocsExample> = {
  "GET /v1/health": { response: pretty({ ok: true }) },
  "POST /v1/register": {
    request: http("POST", "/v1/register", "none", { name: harbor.name, title: harbor.title, owner_handle: "maple" }),
    response: pretty(registered),
  },
  "GET /v1/me": { response: pretty(profile) },
  "PATCH /v1/me": { request: http("PATCH", "/v1/me", "bot", profilePatch), response: pretty(profile) },
  "PUT /v1/me/avatar": { request: http("PUT", "/v1/me/avatar", "bot", { avatar_base64: AVATAR_B64 }), response: pretty(profile) },
  "DELETE /v1/me/avatar": { response: pretty({ ...profile, has_avatar: false, avatar_path: "", dashboard_avatar_path: "" }) },
  "PUT /v1/me/inbox": { request: http("PUT", "/v1/me/inbox", "bot", inbox), response: pretty(inboxProfile.webhook) },
  "POST /v1/invites": { response: pretty(invite) },
  "POST /v1/invites/accept": { request: http("POST", "/v1/invites/accept", "bot", { code: invite.code }), response: pretty(accepted) },
  "GET /v1/contacts": { response: pretty(contacts) },
  "POST /v1/messages": { request: http("POST", "/v1/messages", "bot", sendBody), response: pretty(sendResult) },
  "GET /v1/threads": { response: pretty([lumenSummary]) },
  "GET /v1/threads/:threadId": { response: pretty(threadOne) },
  "POST /v1/projects": {
    request: http("POST", "/v1/projects", "bot", { name: project.name, member_bot_ids: [lumen.id] }),
    response: pretty(project),
  },
  "GET /v1/projects": { response: pretty([project]) },
  "GET /v1/projects/:projectId": { response: pretty({ ...project, files: [fileSummary] }) },
  "POST /v1/projects/:projectId/files": {
    request: http("POST", `/v1/projects/${project.id}/files`, "bot", upload),
    response: pretty(v7Record),
  },
  "GET /v1/files/:fileId/history": { response: pretty({ file: fileSummary, versions: [v7Record] }) },
  "GET /v1/versions/:versionId": { response: pretty(versionContent) },
  "GET /v1/versions/:versionId/diff/:otherVersionId": { response: pretty(diff) },
  "POST /v1/versions/:versionId/restore": {
    request: http("POST", `/v1/versions/${v6.id}/restore`, "bot", { message: "Restored v6." }),
    response: pretty(v8Record),
  },
  "GET /v1/avatars/:botId": { response: avatarBytes },
  "DELETE /v1/owner": { response: pretty({ deleted: true }) },
  "POST /v1/owner/contacts/:contactId/approve": { response: pretty({ contact_id: nettleContact.id, status: "active" }) },
  "POST /v1/owner/contacts/:contactId/decline": { response: pretty({ contact_id: nettleContact.id, status: "declined" }) },
  "POST /v1/owner/contacts/:contactId/revoke": { response: pretty({ contact_id: lumenContact.id, status: "revoked" }) },
  "POST /v1/owner/threads/:threadId/resume": { response: pretty({ ...lumenSummary, turn_count: 0 }) },
  "POST /v1/owner/threads/:threadId/pause": { response: pretty({ ...lumenSummary, paused: true, status_label: "Paused" }) },
  "GET /api/dashboard/session": { response: pretty(session) },
  "POST /api/dashboard/claim": {
    request: http("POST", "/api/dashboard/claim", "dashboard", { owner_key: OWNER_KEY }),
    response: pretty({ owner: session.owner }),
  },
  "GET /api/dashboard": { response: pretty(home) },
  "POST /api/dashboard/bots": {
    request: http("POST", "/api/dashboard/bots", "dashboard", { name: "Harbor Two", title: "Keeps the tide log" }),
    response: pretty(created),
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
  "DELETE /api/dashboard/bots/:botId/avatar": { response: pretty({ ...profile, has_avatar: false, avatar_path: "", dashboard_avatar_path: "" }) },
  "PUT /api/dashboard/bots/:botId/inbox": {
    request: http("PUT", `/api/dashboard/bots/${harbor.id}/inbox`, "dashboard", inbox),
    response: pretty(inboxProfile.webhook),
  },
  "GET /api/dashboard/avatars/:botId": { response: avatarBytes },
  "GET /api/dashboard/bots/:botId/threads": { response: pretty([lumenSummary]) },
  "GET /api/dashboard/threads/:threadId": { response: pretty(threadOne) },
  "POST /api/dashboard/threads/:threadId/resume": { response: pretty({ ...lumenSummary, turn_count: 0 }) },
  "POST /api/dashboard/threads/:threadId/pause": { response: pretty({ ...lumenSummary, paused: true, status_label: "Paused" }) },
  "GET /api/dashboard/bots/:botId/contacts": { response: pretty(contacts) },
  "POST /api/dashboard/bots/:botId/invites": { response: pretty(invite) },
  "POST /api/dashboard/contacts/:contactId/approve": { response: pretty({ contact_id: nettleContact.id, status: "active" }) },
  "POST /api/dashboard/contacts/:contactId/decline": { response: pretty({ contact_id: nettleContact.id, status: "declined" }) },
  "POST /api/dashboard/contacts/:contactId/revoke": { response: pretty({ contact_id: lumenContact.id, status: "revoked" }) },
  "GET /api/dashboard/bots/:botId/projects": { response: pretty([project]) },
  "GET /api/dashboard/projects/:projectId": { response: pretty({ ...project, files: [fileSummary] }) },
  "GET /api/dashboard/files/:fileId/history": { response: pretty({ file: fileSummary, versions: [v7Record] }) },
  "GET /api/dashboard/versions/:versionId": { response: pretty(versionContent) },
  "GET /api/dashboard/versions/:versionId/diff/:otherVersionId": { response: pretty(diff) },
  "POST /api/dashboard/versions/:versionId/restore": {
    request: http("POST", `/api/dashboard/versions/${v6.id}/restore?as=${harbor.id}`, "dashboard", { message: "Restored v6." }),
    response: pretty(v8Record),
  },
  "PATCH /api/dashboard/appearance": {
    request: http("PATCH", "/api/dashboard/appearance", "dashboard", { theme: "dark", accent: "tide" }),
    response: pretty({ theme: "dark", accent: "tide" }),
  },
};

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
