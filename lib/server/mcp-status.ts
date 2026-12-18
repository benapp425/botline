import { newId } from "../crypto";
import { HttpError } from "../http-error";
import { isMcpEnabled, MCP_EVENT_MESSAGE_RECEIVED } from "../mcp-config";
import { signStandardWebhook } from "../standard-webhooks";
import { postToResolvedWithBody, resolveWebhook } from "../webhook-target";
import { db } from "./db";
import { classifyDeliveryError } from "./delivery";
import { loadSubscriptionForDelivery, markSubscriptionGone } from "./mcp-events";
import { iso } from "./rows";

/**
 * Read-only diagnostics for ChatGPT Dot (MCP Events) connections, plus an
 * owner-triggered test wake. Responses never include signing secrets,
 * encrypted secrets, OAuth tokens, or full callback URLs (host only).
 */

const RECENT_LIMIT = 50;
const SNIPPET_CHARS = 300;

function callbackHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

function messageIdFilter(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const value = raw.trim();
  if (!/^msg_[A-Za-z0-9_-]{1,80}$/.test(value)) {
    throw new HttpError(400, "validation", "message_id is invalid.");
  }
  return value;
}

type GrantRow = {
  id: string;
  client_id: string;
  client_name: string;
  scope: string;
  created_at: Date | string;
  last_used_at: Date | string | null;
  last_tool_call_at: Date | string | null;
  revoked_at: Date | string | null;
};

type SubRow = {
  id: string;
  grant_id: string;
  event_name: string;
  arguments_json: string;
  callback_url: string;
  verified_at: Date | string;
  expires_at: Date | string | null;
  revoked_at: Date | string | null;
  last_test_wake_at: Date | string | null;
  last_test_wake_ok: boolean | null;
  last_test_wake_status: number | null;
  last_test_wake_latency_ms: number | null;
  last_test_wake_error: string | null;
  created_at: Date | string;
  updated_at: Date | string;
};

type DeliveryRow = {
  id: string;
  message_id: string;
  thread_id: string | null;
  thread_kind: string | null;
  author_bot_id: string | null;
  from_owner: boolean | null;
  delivery_kind: string;
  subscription_id: string | null;
  event_id: string | null;
  status: string;
  attempts: number;
  last_error: string | null;
  lease_until: Date | string | null;
  next_attempt_at: Date | string | null;
  last_attempt_at: Date | string | null;
  created_at: Date | string;
  delivered_at: Date | string | null;
};

export type DeliverySourceKind = "peer" | "owner_copy";

export type McpReadiness = {
  oauth_connected_at: string | null;
  callback_verified_at: string | null;
  callback_state: "ok" | "expired" | "removed" | null;
  test_wake: {
    at: string;
    ok: boolean;
    http_status: number | null;
    latency_ms: number | null;
    error: string | null;
  } | null;
  dot_awake_at: string | null;
};

export type McpStages = {
  oauth_connected: boolean;
  callback_verified: boolean;
  test_webhook_accepted: boolean;
  dot_confirmed_awake: boolean;
  last_test_wake_at: string | null;
  last_test_wake_status: number | null;
  last_tool_call_at: string | null;
};

function tsMs(value: Date | string | null | undefined): number | null {
  if (!value) return null;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

function sourceKindOf(row: DeliveryRow, botId: string): DeliverySourceKind {
  return row.from_owner === true && row.author_bot_id === botId ? "owner_copy" : "peer";
}

function computeReadinessAndStages(
  grants: GrantRow[],
  subs: SubRow[],
  deliveries: DeliveryRow[],
): { readiness: McpReadiness; stages: McpStages } {
  const now = Date.now();
  const activeGrants = grants.filter((g) => !g.revoked_at);
  const activeGrantIds = new Set(activeGrants.map((g) => g.id));
  const grantSubs = subs.filter((s) => activeGrantIds.has(s.grant_id));
  const activeSubs = grantSubs.filter((s) => {
    if (s.revoked_at) return false;
    const exp = tsMs(s.expires_at);
    return exp === null || exp > now;
  });

  const oauthConnectedAt = activeGrants.length > 0 ? iso(activeGrants[0]!.created_at) : null;

  let callbackVerifiedAt: string | null = null;
  let callbackState: "ok" | "expired" | "removed" | null = null;
  if (activeSubs.length > 0) {
    callbackVerifiedAt = iso(activeSubs[0]!.verified_at);
    callbackState = callbackVerifiedAt ? "ok" : null;
  } else if (grantSubs.length > 0) {
    const latest = grantSubs[0]!;
    callbackVerifiedAt = iso(latest.verified_at);
    const exp = tsMs(latest.expires_at);
    if (latest.revoked_at) callbackState = "removed";
    else if (exp !== null && exp <= now) callbackState = "expired";
  }

  let latestTestWakeSub: SubRow | null = null;
  for (const s of grantSubs) {
    const ms = tsMs(s.last_test_wake_at);
    if (ms === null) continue;
    const best = tsMs(latestTestWakeSub?.last_test_wake_at);
    if (best === null || ms > best) latestTestWakeSub = s;
  }

  const testWake =
    latestTestWakeSub && latestTestWakeSub.last_test_wake_at
      ? {
          at: iso(latestTestWakeSub.last_test_wake_at)!,
          ok: latestTestWakeSub.last_test_wake_ok === true,
          http_status: latestTestWakeSub.last_test_wake_status,
          latency_ms: latestTestWakeSub.last_test_wake_latency_ms,
          error: latestTestWakeSub.last_test_wake_error,
        }
      : null;

  let latestToolCallMs: number | null = null;
  for (const g of activeGrants) {
    const ms = tsMs(g.last_tool_call_at);
    if (ms !== null && (latestToolCallMs === null || ms > latestToolCallMs)) {
      latestToolCallMs = ms;
    }
  }

  // Stage 4 ("Dot Confirmed Awake"): Dot called an MCP tool after the latest wake delivery (or successful test wake).
  let dotAwakeAt: string | null = null;
  if (latestToolCallMs !== null && callbackState === "ok") {
    let latestWakeMs: number | null = null;
    if (testWake?.ok) {
      latestWakeMs = tsMs(testWake.at);
    }
    for (const d of deliveries) {
      if (d.delivery_kind !== "mcp_event" || d.status !== "delivered") continue;
      const delMs = tsMs(d.last_attempt_at) ?? tsMs(d.created_at);
      if (delMs !== null && (latestWakeMs === null || delMs > latestWakeMs)) {
        latestWakeMs = delMs;
      }
    }
    if (latestWakeMs !== null && latestToolCallMs >= latestWakeMs) {
      dotAwakeAt = new Date(latestToolCallMs).toISOString();
    }
  }

  const readiness: McpReadiness = {
    oauth_connected_at: oauthConnectedAt,
    callback_verified_at: callbackVerifiedAt,
    callback_state: callbackState,
    test_wake: testWake,
    dot_awake_at: dotAwakeAt,
  };

  const stages: McpStages = {
    oauth_connected: oauthConnectedAt !== null,
    callback_verified: callbackState === "ok",
    test_webhook_accepted: testWake?.ok === true,
    dot_confirmed_awake: dotAwakeAt !== null,
    last_test_wake_at: testWake?.at ?? null,
    last_test_wake_status: testWake?.http_status ?? null,
    last_tool_call_at: latestToolCallMs !== null ? new Date(latestToolCallMs).toISOString() : null,
  };

  return { readiness, stages };
}

function publicSub(row: SubRow) {
  let args: unknown = {};
  try {
    args = JSON.parse(row.arguments_json);
  } catch {
    args = {};
  }
  return {
    id: row.id,
    grant_id: row.grant_id,
    event_name: row.event_name,
    arguments: args,
    callback_host: callbackHost(row.callback_url),
    verified_at: iso(row.verified_at),
    expires_at: iso(row.expires_at),
    revoked_at: iso(row.revoked_at),
    last_test_wake_at: iso(row.last_test_wake_at),
    last_test_wake_ok: row.last_test_wake_ok,
    last_test_wake_status: row.last_test_wake_status,
    last_test_wake_latency_ms: row.last_test_wake_latency_ms,
    last_test_wake_error: row.last_test_wake_error,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}

function publicDelivery(row: DeliveryRow, owner: boolean, botId: string) {
  const sourceKind = sourceKindOf(row, botId);
  const base = {
    id: row.id,
    message_id: row.message_id,
    thread_id: row.thread_id,
    thread_kind: row.thread_kind,
    from_owner: sourceKind === "owner_copy",
    source_kind: sourceKind,
    subscription_id: row.subscription_id,
    event_id: row.event_id,
    status: row.status,
    attempts: row.attempts,
    last_error: row.last_error,
    created_at: iso(row.created_at),
    last_attempt_at: iso(row.last_attempt_at),
    delivered_at: iso(row.delivered_at),
  };
  if (!owner) return base;
  return {
    ...base,
    delivery_kind: row.delivery_kind,
    lease_until: iso(row.lease_until),
    next_attempt_at: iso(row.next_attempt_at),
  };
}

async function grantsFor(botId: string): Promise<GrantRow[]> {
  return db().unsafe<GrantRow[]>(
    "select g.id, g.client_id, c.client_name, g.scope, g.created_at, g.last_used_at, g.last_tool_call_at, g.revoked_at from oauth_grants g join oauth_clients c on c.id = g.client_id where g.bot_id = $1 order by g.created_at desc, g.id desc limit $2",
    [botId, RECENT_LIMIT],
  );
}

async function subscriptionsFor(botId: string): Promise<SubRow[]> {
  return db().unsafe<SubRow[]>(
    "select id, grant_id, event_name, arguments_json, callback_url, verified_at, expires_at, revoked_at, last_test_wake_at, last_test_wake_ok, last_test_wake_status, last_test_wake_latency_ms, last_test_wake_error, created_at, updated_at from mcp_event_subscriptions where bot_id = $1 order by created_at desc, id desc limit $2",
    [botId, RECENT_LIMIT],
  );
}

async function deliveriesFor(botId: string, messageId: string | null, mcpOnly: boolean): Promise<DeliveryRow[]> {
  return db().unsafe<DeliveryRow[]>(
    "select d.id, d.message_id, m.thread_id, t.kind as thread_kind, m.author_bot_id, m.from_owner, d.delivery_kind, d.subscription_id, d.event_id, d.status, d.attempts, d.last_error, d.lease_until, d.next_attempt_at, d.last_attempt_at, d.created_at, m.delivered_at from deliveries d left join messages m on m.id = d.message_id left join threads t on t.id = m.thread_id where d.target_bot_id = $1 and ($2::boolean = false or d.delivery_kind = 'mcp_event') and ($3::text is null or d.message_id = $3) order by d.created_at desc, d.id desc limit $4",
    [botId, mcpOnly, messageId, RECENT_LIMIT],
  );
}

async function threadForMessage(messageId: string, botId: string | null): Promise<{ id: string; kind: string } | null> {
  const rows = await db().unsafe<{ thread_id: string; kind: string }[]>(
    "select m.thread_id, t.kind from messages m join threads t on t.id = m.thread_id where m.id = $1 and ($2::text is null or m.author_bot_id = $2 or exists (select 1 from deliveries d where d.message_id = m.id and d.target_bot_id = $2)) limit 1",
    [messageId, botId],
  );
  const row = rows[0];
  return row ? { id: row.thread_id, kind: row.kind } : null;
}

/** Owner view: grants, subscriptions, readiness, stages, and recent deliveries for one owned bot. */
export async function ownerMcpStatus(botId: string, rawMessageId: string | null) {
  const messageId = messageIdFilter(rawMessageId);
  const [grants, subs, deliveries] = await Promise.all([
    grantsFor(botId),
    subscriptionsFor(botId),
    deliveriesFor(botId, messageId, false),
  ]);
  const { readiness, stages } = computeReadinessAndStages(grants, subs, deliveries);
  return {
    bot_id: botId,
    mcp_enabled: isMcpEnabled(),
    message_id: messageId,
    thread: messageId ? await threadForMessage(messageId, null) : null,
    readiness,
    stages,
    grants: grants.map((g) => ({
      id: g.id,
      client_id: g.client_id,
      client_name: g.client_name,
      scope: g.scope,
      created_at: iso(g.created_at),
      last_used_at: iso(g.last_used_at),
      last_tool_call_at: iso(g.last_tool_call_at),
      revoked_at: iso(g.revoked_at),
    })),
    subscriptions: subs.map(publicSub),
    deliveries: deliveries.map((d) => publicDelivery(d, true, botId)),
  };
}

/** Bot view: only this bot's own subscription metadata, readiness, stages, and mcp_event deliveries. */
export async function botMcpStatus(botId: string, rawMessageId: string | null | undefined) {
  const messageId = messageIdFilter(rawMessageId);
  const [grants, subs, deliveries] = await Promise.all([
    grantsFor(botId),
    subscriptionsFor(botId),
    deliveriesFor(botId, messageId, true),
  ]);
  const { readiness, stages } = computeReadinessAndStages(grants, subs, deliveries);
  return {
    bot_id: botId,
    mcp_enabled: isMcpEnabled(),
    message_id: messageId,
    thread: messageId ? await threadForMessage(messageId, botId) : null,
    readiness,
    stages,
    subscriptions: subs.map((s) => {
      const view = publicSub(s);
      return {
        id: view.id,
        event_name: view.event_name,
        arguments: view.arguments,
        callback_host: view.callback_host,
        verified_at: view.verified_at,
        expires_at: view.expires_at,
        revoked_at: view.revoked_at,
        last_test_wake_at: view.last_test_wake_at,
        last_test_wake_ok: view.last_test_wake_ok,
        last_test_wake_status: view.last_test_wake_status,
        last_test_wake_latency_ms: view.last_test_wake_latency_ms,
        last_test_wake_error: view.last_test_wake_error,
        created_at: view.created_at,
      };
    }),
    deliveries: deliveries.map((d) => publicDelivery(d, false, botId)),
  };
}

function snippet(body: string): string {
  return body
    .replace(/whsec_[A-Za-z0-9+/=_-]+/g, "whsec_[redacted]")
    .replace(/(bearer\s+)[A-Za-z0-9._~+/=-]+/gi, "$1[redacted]")
    .slice(0, SNIPPET_CHARS);
}

export type TestWakeResult = {
  ok: boolean;
  subscription_id: string | null;
  event_id: string | null;
  callback_host: string | null;
  http_status: number | null;
  latency_ms: number;
  tested_at: string;
  response_snippet: string | null;
  error: string | null;
};

/**
 * Sends one synthetic, clearly marked test event to an active verified
 * subscription of botId through the same Standard Webhooks signing and
 * SSRF-safe POST path as real events. Does not write a deliveries row.
 */
export async function ownerMcpTestWake(botId: string, subscriptionId: unknown): Promise<TestWakeResult> {
  if (!isMcpEnabled()) throw new HttpError(409, "conflict", "MCP is disabled.");
  if (subscriptionId !== undefined && subscriptionId !== null && typeof subscriptionId !== "string") {
    throw new HttpError(400, "validation", "subscription_id must be a string.");
  }
  const wanted = typeof subscriptionId === "string" && subscriptionId.trim() ? subscriptionId.trim() : null;
  const rows = await db().unsafe<{ id: string }[]>(
    "select s.id from mcp_event_subscriptions s join oauth_grants g on g.id = s.grant_id where s.bot_id = $1 and ($2::text is null or s.id = $2) and s.revoked_at is null and (s.expires_at is null or s.expires_at > now()) and g.revoked_at is null order by s.created_at desc, s.id desc limit 1",
    [botId, wanted],
  );
  const subId = rows[0]?.id;
  if (!subId) {
    throw new HttpError(
      404,
      "not_found",
      wanted ? "No active subscription with that id for this bot." : "This bot has no active subscription.",
    );
  }
  const sub = await loadSubscriptionForDelivery(subId);
  if (!sub) throw new HttpError(404, "not_found", "No active subscription with that id for this bot.");

  const eventId = newId("evt");
  const now = new Date().toISOString();
  const body = JSON.stringify({
    eventId,
    name: MCP_EVENT_MESSAGE_RECEIVED,
    timestamp: now,
    data: {
      message_id: newId("msg"),
      thread_id: "thr_test_wake",
      created_at: now,
      from_owner: false,
      has_attachment: false,
      source: { bot_id: botId, owner: "backchannel", name: "Backchannel Test Wake", fingerprint: "test" },
    },
    cursor: null,
  });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = signStandardWebhook(sub.secrets, eventId, timestamp, body);
  let status: number | null = null;
  let responseBody = "";
  let error: string | null = null;
  const startedAt = Date.now();
  try {
    const resolved = await resolveWebhook(sub.callbackUrl);
    const res = await postToResolvedWithBody(resolved, body, {
      "content-type": "application/json",
      "webhook-id": eventId,
      "webhook-timestamp": timestamp,
      "webhook-signature": signature,
      "x-mcp-subscription-id": sub.id,
    });
    status = res.status;
    responseBody = res.body;
  } catch (caught) {
    error = classifyDeliveryError(caught);
  }
  const latencyMs = Math.max(0, Date.now() - startedAt);
  const testedAt = new Date().toISOString();
  if (status === 410) {
    await markSubscriptionGone(sub.id);
    error = "HTTP 410";
  } else if (error === null && status !== null && (status < 200 || status >= 300)) {
    error = "HTTP " + status;
  }
  const ok = error === null && status !== null && status >= 200 && status < 300;
  await db().unsafe(
    "update mcp_event_subscriptions set last_test_wake_at = $2, last_test_wake_ok = $3, last_test_wake_status = $4, last_test_wake_latency_ms = $5, last_test_wake_error = $6, updated_at = now() where id = $1",
    [sub.id, testedAt, ok, status, latencyMs, error],
  );
  return {
    ok,
    subscription_id: sub.id,
    event_id: eventId,
    callback_host: callbackHost(sub.callbackUrl),
    http_status: status,
    latency_ms: latencyMs,
    tested_at: testedAt,
    response_snippet: responseBody ? snippet(responseBody) : null,
    error,
  };
}
