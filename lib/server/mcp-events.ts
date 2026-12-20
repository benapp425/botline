import { randomBytes } from "node:crypto";
import { decryptString, encryptString, newId, secretEquals, sha256Hex } from "../crypto";
import { HttpError } from "../http-error";
import { isMcpEnabled, MCP_EVENT_MESSAGE_RECEIVED } from "../mcp-config";
import {
  canonicalJson,
  decodeStandardWebhookSecret,
  MCP_EVENT_MAX_BYTES,
  mcpSubscriptionSecretAad,
  signStandardWebhook,
  subscriptionIdFor,
} from "../standard-webhooks";
import { postToResolvedWithBody, resolveWebhook, validateWebhookUrl } from "../webhook-target";
import { db, type Tx } from "./db";
import type { AuthenticatedMcpGrant } from "./oauth";
import type { BotRow } from "./rows";

const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
const MIN_TTL_MS = 5 * 60 * 1000;
const MAX_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const SECRET_ROTATION_WINDOW_MS = 5 * 60 * 1000;
const VERIFY_CACHE_TTL_MS = 5 * 60 * 1000;
const VERIFY_TIMEOUT_MS = 10_000;
const LEASE_SECONDS = 60;

export class McpRpcError extends Error {
  constructor(
    public readonly code: number,
    message: string,
    public readonly data?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "McpRpcError";
  }
}

export const MCP_EVENT_DEFINITIONS = [
  {
    name: MCP_EVENT_MESSAGE_RECEIVED,
    description:
      "Fired when this bot receives a new Backchannel message. Call read_thread with the thread_id to read the message body.",
    delivery: ["webhook"],
    inputSchema: {
      type: "object",
      properties: {
        thread_id: {
          type: "string",
          description: "Optional thread ID to monitor. Omit to monitor all threads for this bot.",
        },
      },
      additionalProperties: false,
    },
    payloadSchema: {
      type: "object",
      properties: {
        message_id: { type: "string" },
        thread_id: { type: "string" },
        created_at: { type: "string" },
        from_owner: { type: "boolean" },
        has_attachment: { type: "boolean" },
        source: {
          type: "object",
          properties: {
            bot_id: { type: "string" },
            owner: { type: "string" },
            name: { type: "string" },
            fingerprint: { type: "string" },
          },
          required: ["bot_id", "owner", "name", "fingerprint"],
          additionalProperties: false,
        },
      },
      required: ["message_id", "thread_id", "created_at", "from_owner", "has_attachment", "source"],
      additionalProperties: false,
    },
  },
] as const;

const verifyCache = new Map<string, number>();

export function clearVerifyCache(): void {
  verifyCache.clear();
}

function isVerifyCached(key: string): boolean {
  const exp = verifyCache.get(key);
  if (!exp) return false;
  if (exp <= Date.now()) {
    verifyCache.delete(key);
    return false;
  }
  return true;
}

function rememberVerify(key: string): void {
  if (verifyCache.size > 500) {
    const now = Date.now();
    for (const [k, exp] of verifyCache.entries()) {
      if (exp <= now) verifyCache.delete(k);
    }
    if (verifyCache.size > 500) {
      const firstKey = verifyCache.keys().next().value;
      if (firstKey) verifyCache.delete(firstKey);
    }
  }
  verifyCache.set(key, Date.now() + VERIFY_CACHE_TTL_MS);
}

function validateEventArguments(raw: unknown): Record<string, string> {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new McpRpcError(-32602, "arguments must be an object.");
  }
  const obj = raw as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k !== "thread_id") {
      throw new McpRpcError(-32602, "Unknown filter argument: " + k);
    }
    if (v !== undefined && v !== null) {
      if (typeof v !== "string" || !v.trim() || v.length > 120) {
        throw new McpRpcError(-32602, "thread_id must be a non-empty string.");
      }
      out.thread_id = v.trim();
    }
  }
  return out;
}

async function assertBotCanAccessThread(botId: string, threadId: string): Promise<void> {
  const rows = await db().unsafe<{ id: string }[]>(
    `select t.id from threads t
     where t.id = $1 and (
       (t.kind = 'group' and exists (
         select 1 from thread_members tm where tm.thread_id = t.id and tm.bot_id = $2 and tm.status = 'active'
       ))
       or (t.kind <> 'group' and exists (
         select 1 from contacts c where c.id = t.contact_id and (c.receiving_bot_id = $2 or c.requesting_bot_id = $2)
       ))
     ) limit 1`,
    [threadId, botId],
  );
  if (!rows[0]) {
    throw new McpRpcError(-32602, "Thread not found or not accessible to this bot.");
  }
}

function resolveExpiry(ttlMs: unknown): Date | null {
  if (ttlMs === null) return null;
  if (ttlMs === undefined) return new Date(Date.now() + DEFAULT_TTL_MS);
  if (typeof ttlMs !== "number" || !Number.isFinite(ttlMs) || ttlMs <= 0) {
    throw new McpRpcError(-32602, "ttlMs must be a positive number or null.");
  }
  const clamped = Math.max(MIN_TTL_MS, Math.min(MAX_TTL_MS, Math.floor(ttlMs)));
  return new Date(Date.now() + clamped);
}

async function verifyCallback(subscriptionId: string, callbackUrl: string, secret: string): Promise<void> {
  let resolved;
  try {
    resolved = await resolveWebhook(callbackUrl);
  } catch (caught) {
    const reason = caught instanceof HttpError ? "invalid_url" : "dns_failed";
    throw new McpRpcError(-32015, "CallbackEndpointError", { reason });
  }

  const challenge = randomBytes(24).toString("base64url");
  const webhookId = "msg_verification_" + randomBytes(12).toString("hex");
  const timestamp = String(Math.floor(Date.now() / 1000));
  const body = JSON.stringify({ type: "verification", challenge });
  const signature = signStandardWebhook(secret, webhookId, timestamp, body);

  let status: number;
  let responseBody: string;
  try {
    const res = await postToResolvedWithBody(
      resolved,
      body,
      {
        "content-type": "application/json",
        "webhook-id": webhookId,
        "webhook-timestamp": timestamp,
        "webhook-signature": signature,
        "x-mcp-subscription-id": subscriptionId,
      },
      VERIFY_TIMEOUT_MS,
    );
    status = res.status;
    responseBody = res.body;
  } catch (caught) {
    const isTimeout = caught instanceof Error && caught.message === "timeout";
    throw new McpRpcError(-32015, "CallbackEndpointError", {
      reason: isTimeout ? "timeout" : "connection_failed",
    });
  }

  if (status < 200 || status >= 300) {
    throw new McpRpcError(-32015, "CallbackEndpointError", { reason: "http_error", status });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(responseBody);
  } catch {
    throw new McpRpcError(-32015, "CallbackEndpointError", { reason: "challenge_failed" });
  }
  const echoed =
    parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>).challenge
      : null;
  if (typeof echoed !== "string" || !secretEquals(echoed, challenge)) {
    throw new McpRpcError(-32015, "CallbackEndpointError", { reason: "challenge_failed" });
  }
}

export async function subscribeMcpEvent(
  grant: AuthenticatedMcpGrant,
  params: Record<string, unknown>,
): Promise<{ id: string; refreshBefore: string | null; cursor: null; truncated: false }> {
  const name = typeof params.name === "string" ? params.name : "";
  if (name !== MCP_EVENT_MESSAGE_RECEIVED) {
    throw new McpRpcError(-32602, "Unknown event: " + (name || "(missing)"));
  }
  const args = validateEventArguments(params.arguments);
  if (args.thread_id) {
    await assertBotCanAccessThread(grant.bot.id, args.thread_id);
  }

  const delivery = params.delivery;
  if (!delivery || typeof delivery !== "object" || Array.isArray(delivery)) {
    throw new McpRpcError(-32602, "delivery object is required.");
  }
  const d = delivery as Record<string, unknown>;
  if (d.mode !== "webhook") {
    throw new McpRpcError(-32602, "Only webhook delivery mode is supported.");
  }
  const rawUrl = typeof d.url === "string" ? d.url : "";
  let callbackUrl: string;
  try {
    callbackUrl = validateWebhookUrl(rawUrl);
  } catch {
    throw new McpRpcError(-32015, "CallbackEndpointError", { reason: "invalid_url" });
  }

  const secret = typeof d.secret === "string" ? d.secret : "";
  if (!decodeStandardWebhookSecret(secret)) {
    throw new McpRpcError(-32602, "delivery.secret must be a whsec_ base64 key decoding to 24-64 bytes.");
  }

  const expiresAt = resolveExpiry(params.ttlMs);
  const argsJson = canonicalJson(args);
  const subId = subscriptionIdFor(grant.bot.id, callbackUrl, name, args);
  const cacheKey = grant.bot.id + ":" + callbackUrl + ":" + sha256Hex(secret);

  if (!isVerifyCached(cacheKey)) {
    await verifyCallback(subId, callbackUrl, secret);
    rememberVerify(cacheKey);
  }

  const aad = mcpSubscriptionSecretAad(subId);
  const secretEnc = encryptString(secret, aad);

  const existingRows = await db().unsafe<{ id: string; secret_enc: Buffer; revoked_at: Date | string | null }[]>(
    "select id, secret_enc, revoked_at from mcp_event_subscriptions where id = $1 limit 1",
    [subId],
  );
  const existing = existingRows[0];

  let prevSecretEnc: Buffer | null = null;
  let prevSecretUntil: Date | null = null;
  if (existing && !existing.revoked_at) {
    try {
      const oldPlain = decryptString(Buffer.from(existing.secret_enc), aad);
      if (oldPlain !== secret) {
        prevSecretEnc = Buffer.from(existing.secret_enc);
        prevSecretUntil = new Date(Date.now() + SECRET_ROTATION_WINDOW_MS);
      }
    } catch {
      // ignore if previous secret cannot be decrypted
    }
  }

  await db().unsafe(
    "insert into mcp_event_subscriptions (id, grant_id, bot_id, event_name, arguments_json, callback_url, secret_enc, prev_secret_enc, prev_secret_until, verified_at, expires_at, revoked_at, updated_at) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, now(), $10, null, now()) on conflict (id) do update set grant_id = excluded.grant_id, secret_enc = excluded.secret_enc, prev_secret_enc = excluded.prev_secret_enc, prev_secret_until = excluded.prev_secret_until, verified_at = now(), expires_at = excluded.expires_at, revoked_at = null, updated_at = now()",
    [subId, grant.grantId, grant.bot.id, name, argsJson, callbackUrl, secretEnc, prevSecretEnc, prevSecretUntil, expiresAt],
  );

  return {
    id: subId,
    refreshBefore: expiresAt ? expiresAt.toISOString() : null,
    cursor: null,
    truncated: false,
  };
}

export async function unsubscribeMcpEvent(
  grant: AuthenticatedMcpGrant,
  params: Record<string, unknown>,
): Promise<Record<string, never>> {
  const name = typeof params.name === "string" ? params.name : "";
  if (name !== MCP_EVENT_MESSAGE_RECEIVED) {
    throw new McpRpcError(-32602, "Unknown event: " + (name || "(missing)"));
  }
  const args = validateEventArguments(params.arguments);
  const delivery = params.delivery;
  if (!delivery || typeof delivery !== "object" || Array.isArray(delivery)) {
    throw new McpRpcError(-32602, "delivery object is required.");
  }
  const d = delivery as Record<string, unknown>;
  if (d.mode !== "webhook" || typeof d.url !== "string" || !d.url.trim()) {
    throw new McpRpcError(-32602, "delivery.mode and delivery.url are required.");
  }
  let callbackUrl: string;
  try {
    callbackUrl = new URL(d.url.trim()).toString();
  } catch {
    return {};
  }
  const subId = subscriptionIdFor(grant.bot.id, callbackUrl, name, args);
  await db().unsafe(
    "update mcp_event_subscriptions set revoked_at = coalesce(revoked_at, now()), updated_at = now() where id = $1 and bot_id = $2",
    [subId, grant.bot.id],
  );
  return {};
}

async function targetNotifiesOwner(tx: Tx, botId: string): Promise<boolean> {
  const [row] = await tx<{ notify_while_chatting: boolean }[]>`select notify_while_chatting from bots where id = ${botId}`;
  return row?.notify_while_chatting === true;
}

export function buildMcpEventPayload(
  eventId: string,
  sender: Pick<BotRow, "id" | "owner_handle" | "name" | "fingerprint">,
  message: {
    id: string;
    thread_id: string;
    created_at: string;
    from_owner?: boolean;
    has_attachment?: boolean;
    owner_notify?: boolean;
  },
): string {
  const body = JSON.stringify({
    eventId,
    name: MCP_EVENT_MESSAGE_RECEIVED,
    timestamp: message.created_at,
    data: {
      message_id: message.id,
      thread_id: message.thread_id,
      created_at: message.created_at,
      from_owner: Boolean(message.from_owner),
      has_attachment: Boolean(message.has_attachment),
      ...(message.owner_notify ? { owner_notify: true } : {}),
      source: {
        bot_id: sender.id,
        owner: sender.owner_handle,
        name: sender.name,
        fingerprint: sender.fingerprint,
      },
    },
    cursor: null,
  });
  if (Buffer.byteLength(body, "utf8") > MCP_EVENT_MAX_BYTES) {
    throw new Error("MCP event payload exceeds 256 KiB.");
  }
  return body;
}

type ActiveSubRow = {
  id: string;
  arguments_json: string;
};

export async function queueMcpEventDeliveries(
  tx: Tx,
  input: {
    messageId: string;
    threadId: string;
    createdAt: string;
    fromOwner?: boolean;
    hasAttachment?: boolean;
    sender: Pick<BotRow, "id" | "owner_handle" | "name" | "fingerprint">;
    targetBotId: string;
    muted?: boolean;
    /** Peer message: mark owner_notify when the target bot's owner turned on Notify While Bots Chat. */
    ownerNotify?: boolean;
  },
): Promise<string[]> {
  if (!isMcpEnabled() || input.muted) return [];
  const subs = await tx.unsafe<ActiveSubRow[]>(
    "select s.id, s.arguments_json from mcp_event_subscriptions s join oauth_grants g on g.id = s.grant_id where s.bot_id = $1 and s.event_name = $2 and s.revoked_at is null and (s.expires_at is null or s.expires_at > now()) and g.revoked_at is null",
    [input.targetBotId, MCP_EVENT_MESSAGE_RECEIVED],
  );
  if (subs.length === 0) return [];

  const deliveryIds: string[] = [];
  for (const sub of subs) {
    let filterThreadId: string | undefined;
    try {
      const parsed = JSON.parse(sub.arguments_json) as Record<string, unknown>;
      if (typeof parsed.thread_id === "string") filterThreadId = parsed.thread_id;
    } catch {
      continue;
    }
    if (filterThreadId && filterThreadId !== input.threadId) continue;

    const deliveryId = newId("dlv");
    const eventId = newId("evt");
    const payload = buildMcpEventPayload(eventId, input.sender, {
      id: input.messageId,
      thread_id: input.threadId,
      created_at: input.createdAt,
      from_owner: input.fromOwner,
      has_attachment: input.hasAttachment,
      owner_notify: input.ownerNotify === true && (await targetNotifiesOwner(tx, input.targetBotId)),
    });
    await tx.unsafe(
      "insert into deliveries (id, message_id, target_bot_id, status, attempts, payload, next_attempt_at, lease_until, delivery_kind, subscription_id, event_id) values ($1, $2, $3, 'Pending', 0, $4, now(), now() + make_interval(secs => $5), 'mcp_event', $6, $7)",
      [deliveryId, input.messageId, input.targetBotId, payload, LEASE_SECONDS, sub.id, eventId],
    );
    deliveryIds.push(deliveryId);
  }
  return deliveryIds;
}

export type ActiveMcpSubForDelivery = {
  id: string;
  callbackUrl: string;
  secrets: string[];
};

export async function loadSubscriptionForDelivery(subscriptionId: string): Promise<ActiveMcpSubForDelivery | null> {
  if (!isMcpEnabled()) return null;
  const rows = await db().unsafe<{
    id: string;
    callback_url: string;
    secret_enc: Buffer;
    prev_secret_enc: Buffer | null;
    prev_secret_until: Date | string | null;
  }[]>(
    "select s.id, s.callback_url, s.secret_enc, s.prev_secret_enc, s.prev_secret_until from mcp_event_subscriptions s join oauth_grants g on g.id = s.grant_id where s.id = $1 and s.revoked_at is null and (s.expires_at is null or s.expires_at > now()) and g.revoked_at is null limit 1",
    [subscriptionId],
  );
  const row = rows[0];
  if (!row) return null;

  const aad = mcpSubscriptionSecretAad(row.id);
  const secrets = [decryptString(Buffer.from(row.secret_enc), aad)];
  if (row.prev_secret_enc && row.prev_secret_until && new Date(row.prev_secret_until).getTime() > Date.now()) {
    try {
      const prev = decryptString(Buffer.from(row.prev_secret_enc), aad);
      if (prev && prev !== secrets[0]) secrets.push(prev);
    } catch {
      // ignore
    }
  }
  return { id: row.id, callbackUrl: row.callback_url, secrets };
}

export async function markSubscriptionGone(subscriptionId: string): Promise<void> {
  await db().unsafe(
    "update mcp_event_subscriptions set revoked_at = coalesce(revoked_at, now()), updated_at = now() where id = $1",
    [subscriptionId],
  );
}
