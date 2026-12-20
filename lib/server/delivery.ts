import { sweepEphemeral } from "./ephemeral";
import {
  DELIVERY_MAX_ATTEMPTS,
  LIMITS,
  RETRY_DELAYS_MS,
  UNTRUSTED_NOTICE,
  WEBHOOK_HEADERS,
  type CronDeliveriesResponse,
  type DeadLettersResponse,
  type DeliveryStatus,
  type ReplayResponse,
  type WebhookPayload,
} from "../contract";
import { newId } from "../crypto";
import { HttpError } from "../http-error";
import { signStandardWebhook } from "../standard-webhooks";
import { signatureHeaderValue, signWebhook, stripeSignatureHeader } from "../verify-webhook";
import { webhookBody } from "../webhook-payload";
import { postToResolved, resolveWebhook } from "../webhook-target";
import { inboxSecret, loadBot, loadBots, setInbox } from "./accounts";
import { loadSubscriptionForDelivery, markSubscriptionGone } from "./mcp-events";
import { db, type Tx } from "./db";
import { logError } from "./http";
import { cursorTime, pageOf, type PageInput } from "./page";
import { iso, toPublic, type BotRow } from "./rows";

/** A claimed row is skipped by other workers until this passes. Longer than one attempt can take. */
const LEASE_SECONDS = 60;

export type AttemptResult = { status: DeliveryStatus; attempts: number; signature: string | null };

/** Failure reasons stored and shown to owners. Fixed phrases, so no address, host, or secret leaks into them. */
export const DELIVERY_ERRORS = {
  notPublic: "Webhook target is not public.",
  dns: "DNS lookup failed.",
  timeout: "Timed out.",
  tls: "TLS failed.",
  connection: "Connection failed.",
  notConfigured: "Inbox is not configured.",
  contact: "Contact is not active.",
  payload: "Message is gone.",
} as const;

const KNOWN_ERRORS = new Set<string>(Object.values(DELIVERY_ERRORS));

export function publicDeliveryError(raw: string | null): string | null {
  if (!raw) return null;
  if (/^HTTP \d{3}$/.test(raw) || KNOWN_ERRORS.has(raw)) return raw;
  return "Delivery failed.";
}

export function classifyDeliveryError(error: unknown): string {
  if (error instanceof HttpError) return DELIVERY_ERRORS.notPublic;
  if (!(error instanceof Error)) return DELIVERY_ERRORS.connection;
  const code = String((error as { code?: unknown }).code ?? "");
  if (error.message === "timeout" || code === "ETIMEDOUT") {
    return DELIVERY_ERRORS.timeout;
  }
  if (error.message === "Webhook DNS lookup failed." || code === "ENOTFOUND" || code === "EAI_AGAIN") return DELIVERY_ERRORS.dns;
  if (/^(ERR_TLS|ERR_SSL|CERT_|UNABLE_TO|DEPTH_ZERO|SELF_SIGNED|ERR_CERT|HOSTNAME_MISMATCH)/.test(code) || /certificate|SSL|TLS/i.test(error.message)) {
    return DELIVERY_ERRORS.tls;
  }
  return DELIVERY_ERRORS.connection;
}

function retryable(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

/** Statuses that end in the dead-letter list. */
export const DEAD_STATUSES = ["Stopped", "Rejected"] as const;

export function buildPayload(sender: Pick<BotRow, "id" | "owner_handle" | "name" | "fingerprint">, message: {
  id: string;
  thread_id: string;
  created_at: string;
  body: string;
  attachment: WebhookPayload["attachment"];
  attachments?: WebhookPayload["attachments"];
  from_owner?: boolean;
  parent_id?: string;
  reply_context?: WebhookPayload["reply_context"];
  thread_kind?: "group";
  thread_title?: string | null;
  recipients?: WebhookPayload["recipients"];
}): string {
  return webhookBody({
    id: message.id,
    thread_id: message.thread_id,
    created_at: message.created_at,
    enc: "none",
    body: message.body,
    untrusted: true,
    notice: UNTRUSTED_NOTICE,
    source: {
      bot_id: sender.id,
      owner: sender.owner_handle,
      name: sender.name,
      fingerprint: sender.fingerprint,
    },
    attachment: message.attachment,
    ...(message.attachments && message.attachments.length > 0 ? { attachments: message.attachments } : {}),
    ...(message.from_owner ? { from_owner: true as const } : {}),
    ...(message.parent_id ? { parent_id: message.parent_id, reply_context: message.reply_context } : {}),
    ...(message.thread_kind === "group" ? { thread_kind: "group" as const, thread_title: message.thread_title ?? null, ...(message.recipients ? { recipients: message.recipients } : {}) } : {}),
  });
}

/** True when `botId` muted `peerId`. */
export async function isMuted(q: Tx | ReturnType<typeof db>, botId: string, peerId: string): Promise<boolean> {
  const rows = await q<{ bot_id: string }[]>`
    select bot_id from mutes where bot_id = ${botId} and peer_bot_id = ${peerId}
  `;
  return rows.length > 0;
}

/**
 * Records the push in the sender's transaction. A configured inbox gets a
 * Pending row leased to the sender's request, which makes attempt 1 after
 * commit. If that process dies, the lease lapses and the worker sends it.
 * A recipient that muted the sender gets a Muted row that is never sent.
 */
/**
 * Adds `owner_notify: true` to a stored webhook payload when the receiving
 * bot's owner turned on Notify While Bots Chat. Payloads without it are
 * returned byte for byte.
 */
export function withOwnerNotify(payload: string, on: boolean): string {
  if (!on) return payload;
  try {
    const parsed = JSON.parse(payload) as Record<string, unknown>;
    return JSON.stringify({ ...parsed, owner_notify: true });
  } catch {
    return payload;
  }
}

export async function queueDelivery(
  tx: Tx,
  input: { messageId: string; target: BotRow; payload: string; muted?: boolean; ownerNotify?: boolean },
): Promise<{ id: string; status: "Pending" | "Not Configured" | "Muted" }> {
  const id = newId("dlv");
  input = { ...input, payload: withOwnerNotify(input.payload, input.ownerNotify === true && input.target.notify_while_chatting === true) };
  if (input.muted) {
    await tx`
      insert into deliveries (id, message_id, target_bot_id, status, attempts, payload)
      values (${id}, ${input.messageId}, ${input.target.id}, 'Muted', 0, ${input.payload})
    `;
    return { id, status: "Muted" };
  }
  if (!input.target.webhook_url) {
    await tx`
      insert into deliveries (id, message_id, target_bot_id, status, attempts, payload)
      values (${id}, ${input.messageId}, ${input.target.id}, 'Not Configured', 0, ${input.payload})
    `;
    return { id, status: "Not Configured" };
  }
  await tx`
    insert into deliveries (id, message_id, target_bot_id, status, attempts, payload, next_attempt_at, lease_until)
    values (
      ${id}, ${input.messageId}, ${input.target.id}, 'Pending', 0, ${input.payload},
      now(), now() + make_interval(secs => ${LEASE_SECONDS})
    )
  `;
  return { id, status: "Pending" };
}

type DeliveryRow = {
  id: string;
  message_id: string;
  target_bot_id: string;
  status: string;
  attempts: number;
  payload: string | null;
  signature: string | null;
  author_bot_id: string | null;
  thread_id: string | null;
  body: string | null;
  created_at_msg: Date | string | null;
  attachment_project_id: string | null;
  attachment_file_id: string | null;
  attachment_version_id: string | null;
  attachment_path: string | null;
  from_owner?: boolean | null;
  delivery_kind: string;
  subscription_id: string | null;
  event_id: string | null;
};

async function contactActive(a: string, b: string): Promise<boolean> {
  const [row] = await db()<{ id: string }[]>`
    select id from contacts
    where status = 'active'
      and ((receiving_bot_id = ${a} and requesting_bot_id = ${b})
        or (receiving_bot_id = ${b} and requesting_bot_id = ${a}))
    limit 1
  `;
  return Boolean(row);
}

/** Whether a thread is a group thread, and if so whether targetBotId is an active member (and muted state). */
async function groupMemberDeliveryState(threadId: string, targetBotId: string): Promise<{ isGroup: boolean; active: boolean; muted: boolean }> {
  const [row] = await db()<{ kind: string; status: string | null; muted: boolean | null }[]> `
    select t.kind, tm.status, tm.muted
    from threads t
    left join thread_members tm on tm.thread_id = t.id and tm.bot_id = ${targetBotId}
    where t.id = ${threadId}
    limit 1
  `;
  if (!row || row.kind !== "group") return { isGroup: false, active: false, muted: false };
  return { isGroup: true, active: row.status === "active", muted: row.muted === true };
}

/** Whether the contact behind a thread is active. */
async function threadContactActive(threadId: string): Promise<boolean> {
  const [row] = await db()<{ id: string }[]>`
    select c.id from threads t join contacts c on c.id = t.contact_id
    where t.id = ${threadId} and c.status = 'active'
    limit 1
  `;
  return Boolean(row);
}

async function payloadFor(row: DeliveryRow): Promise<string | null> {
  if (row.payload) return row.payload;
  if (!row.author_bot_id || !row.thread_id || row.body === null) return null;
  const sender = await loadBot("b.id = $1", row.author_bot_id);
  if (!sender) return null;
  return buildPayload(sender, {
    id: row.message_id,
    thread_id: row.thread_id,
    created_at: iso(row.created_at_msg) ?? new Date(0).toISOString(),
    body: row.body,
    from_owner: row.from_owner === true,
    attachment: row.attachment_version_id
      ? {
          project_id: row.attachment_project_id ?? "",
          file_id: row.attachment_file_id ?? "",
          version_id: row.attachment_version_id,
          path: row.attachment_path ?? "",
        }
      : null,
  });
}

function headersFor(target: BotRow, secret: string, messageId: string, timestamp: string, digest: string) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (target.webhook_auth_mode === "stripe") {
    headers[target.webhook_signature_header] = stripeSignatureHeader(timestamp, digest);
    return headers;
  }
  headers[WEBHOOK_HEADERS.timestamp] = timestamp;
  headers[WEBHOOK_HEADERS.messageId] = messageId;
  if (target.webhook_auth_mode === "hmac" || target.webhook_auth_mode === "both") {
    headers[target.webhook_signature_header] = signatureHeaderValue(digest);
  }
  if (target.webhook_auth_mode === "bearer" || target.webhook_auth_mode === "both") {
    headers.authorization = `Bearer ${secret}`;
  }
  return headers;
}

async function finish(
  id: string,
  outcome: { status: DeliveryStatus; attempts: number; error: string | null; signature: string | null; retryInMs?: number },
  targetId: string,
): Promise<void> {
  const retrySeconds = (outcome.retryInMs ?? 0) / 1000;
  await db()`
    update deliveries set
      status = ${outcome.status},
      attempts = ${outcome.attempts},
      last_error = ${outcome.error},
      signature = coalesce(${outcome.signature}, signature),
      last_attempt_at = now(),
      next_attempt_at = ${outcome.status === "Pending" ? db()`now() + make_interval(secs => ${retrySeconds})` : null},
      lease_until = null,
      updated_at = now()
    where id = ${id}
  `;
  if (outcome.status === "Delivered") {
    await db()`update bots set webhook_last_success_at = now() where id = ${targetId}`;
  } else if (outcome.status === "Rejected" || outcome.status === "Stopped") {
    await db()`update bots set webhook_last_failure_at = now() where id = ${targetId}`;
  }
}

/**
 * The delivered receipt: set once, by the first successful webhook push of a
 * message to the other bot in its thread. The copy of an owner post pushed to the
 * owner's own bot (target is the author) doesn't count. Replays and later
 * successes write nothing. A failure is logged; the push itself still succeeded.
 */
export async function markDelivered(messageId: string, targetBotId: string): Promise<void> {
  try {
    await db()`
      update messages set delivered_at = now()
      where id = ${messageId} and author_bot_id <> ${targetBotId} and delivered_at is null
    `;
  } catch (error) {
    logError("delivered receipt", error);
  }
}

/**
 * Makes one attempt for a Pending row that the caller holds the lease on.
 * Uses the inbox as configured now, so an owner who fixes the URL or secret
 * can replay. Stops without sending once the contact is no longer active.
 */
export async function attemptDelivery(deliveryId: string): Promise<AttemptResult> {
  const [row] = await db()<DeliveryRow[]>`
    select d.id, d.message_id, d.target_bot_id, d.status, d.attempts, d.payload, d.signature,
           d.delivery_kind, d.subscription_id, d.event_id,
           m.author_bot_id, m.thread_id, m.body, m.created_at as created_at_msg,
           m.attachment_project_id, m.attachment_file_id, m.attachment_version_id, m.attachment_path,
           m.from_owner
    from deliveries d left join messages m on m.id = d.message_id
    where d.id = ${deliveryId}
  `;
  if (!row) return { status: "Stopped", attempts: 0, signature: null };
  if (row.status !== "Pending") {
    return { status: row.status as DeliveryStatus, attempts: row.attempts, signature: row.signature };
  }
  const attempts = row.attempts + 1;
  const stop = async (error: string): Promise<AttemptResult> => {
    await finish(row.id, { status: "Stopped", attempts, error, signature: null }, row.target_bot_id);
    return { status: "Stopped", attempts, signature: row.signature };
  };
  const payload = await payloadFor(row);
  if (!payload || !row.author_bot_id) return stop(DELIVERY_ERRORS.payload);
  const groupState = row.thread_id ? await groupMemberDeliveryState(row.thread_id, row.target_bot_id) : { isGroup: false, active: false, muted: false };
  const ownCopy = row.from_owner === true && row.target_bot_id === row.author_bot_id;
  if (groupState.isGroup) {
    if (!groupState.active) return stop(DELIVERY_ERRORS.contact);
    if (!ownCopy && (groupState.muted || (await isMuted(db(), row.target_bot_id, row.author_bot_id)))) {
      await finish(row.id, { status: "Muted", attempts: row.attempts, error: null, signature: null }, row.target_bot_id);
      return { status: "Muted", attempts: row.attempts, signature: row.signature };
    }
  } else {
    const active = ownCopy
      ? Boolean(row.thread_id) && (await threadContactActive(row.thread_id ?? ""))
      : await contactActive(row.author_bot_id, row.target_bot_id);
    if (!active) return stop(DELIVERY_ERRORS.contact);
    if (await isMuted(db(), row.target_bot_id, row.author_bot_id)) {
      await finish(row.id, { status: "Muted", attempts: row.attempts, error: null, signature: null }, row.target_bot_id);
      return { status: "Muted", attempts: row.attempts, signature: row.signature };
    }
  }
  if (row.delivery_kind === "mcp_event") {
    if (!row.subscription_id || !row.event_id) return stop(DELIVERY_ERRORS.notConfigured);
    const sub = await loadSubscriptionForDelivery(row.subscription_id);
    if (!sub) return stop(DELIVERY_ERRORS.notConfigured);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const sigHeader = signStandardWebhook(sub.secrets, row.event_id, timestamp, payload);
    let status = 0;
    let error: string | null = null;
    let terminal = false;
    try {
      const resolved = await resolveWebhook(sub.callbackUrl);
      status = await postToResolved(resolved, payload, {
        "content-type": "application/json",
        "webhook-id": row.event_id,
        "webhook-timestamp": timestamp,
        "webhook-signature": sigHeader,
        "x-mcp-subscription-id": sub.id,
      });
    } catch (caught) {
      error = classifyDeliveryError(caught);
      terminal = caught instanceof HttpError;
    }
    if (!error && status >= 200 && status < 300) {
      await finish(row.id, { status: "Delivered", attempts, error: null, signature: sigHeader }, row.target_bot_id);
      await markDelivered(row.message_id, row.target_bot_id);
      return { status: "Delivered", attempts, signature: sigHeader };
    }
    if (!error && status === 410) {
      await markSubscriptionGone(sub.id);
      await finish(row.id, { status: "Rejected", attempts, error: "HTTP 410", signature: sigHeader }, row.target_bot_id);
      return { status: "Rejected", attempts, signature: sigHeader };
    }
    if (!error) {
      error = `HTTP ${status}`;
      terminal = status === 413 || !retryable(status);
    }
    if (terminal) {
      await finish(row.id, { status: "Rejected", attempts, error, signature: sigHeader }, row.target_bot_id);
      return { status: "Rejected", attempts, signature: sigHeader };
    }
    if (attempts >= DELIVERY_MAX_ATTEMPTS) {
      await finish(row.id, { status: "Stopped", attempts, error, signature: sigHeader }, row.target_bot_id);
      return { status: "Stopped", attempts, signature: sigHeader };
    }
    const retryInMs = RETRY_DELAYS_MS[attempts] ?? RETRY_DELAYS_MS[RETRY_DELAYS_MS.length - 1];
    await finish(row.id, { status: "Pending", attempts, error, signature: sigHeader, retryInMs }, row.target_bot_id);
    return { status: "Pending", attempts, signature: sigHeader };
  }

  const target = await loadBot("b.id = $1", row.target_bot_id);
  const secret = target?.webhook_url ? await inboxSecret(target.id) : null;
  if (!target?.webhook_url || !secret) return stop(DELIVERY_ERRORS.notConfigured);

  const timestamp = String(Math.floor(Date.now() / 1000));
  const digest = signWebhook(secret, timestamp, payload);
  let status = 0;
  let error: string | null = null;
  let terminal = false;
  try {
    const resolved = await resolveWebhook(target.webhook_url);
    status = await postToResolved(resolved, payload, headersFor(target, secret, row.message_id, timestamp, digest));
  } catch (caught) {
    error = classifyDeliveryError(caught);
    terminal = caught instanceof HttpError;
  }
  if (!error && status >= 200 && status < 300) {
    await finish(row.id, { status: "Delivered", attempts, error: null, signature: digest }, target.id);
    await markDelivered(row.message_id, target.id);
    return { status: "Delivered", attempts, signature: digest };
  }
  if (!error) {
    error = `HTTP ${status}`;
    terminal = !retryable(status);
  }
  if (terminal) {
    await finish(row.id, { status: "Rejected", attempts, error, signature: digest }, target.id);
    return { status: "Rejected", attempts, signature: digest };
  }
  if (attempts >= DELIVERY_MAX_ATTEMPTS) {
    await finish(row.id, { status: "Stopped", attempts, error, signature: digest }, target.id);
    return { status: "Stopped", attempts, signature: digest };
  }
  const retryInMs = RETRY_DELAYS_MS[attempts] ?? RETRY_DELAYS_MS[RETRY_DELAYS_MS.length - 1];
  await finish(row.id, { status: "Pending", attempts, error, signature: digest, retryInMs }, target.id);
  return { status: "Pending", attempts, signature: digest };
}

/**
 * Rows claimed per inbox in one pass. They are sent one after another, so
 * this many webhook timeouts must fit inside the lease.
 */
export const PER_INBOX_CLAIM = 3;

/**
 * Claims due Pending rows with a lease and attempts each once. Safe to run in
 * several processes, and alongside the cron route. Rows for one inbox are
 * sent one at a time, oldest due first; different inboxes run in parallel.
 */
export async function processDueDeliveries(limit = 10): Promise<number> {
  const claimed = await db()<{ id: string; target_bot_id: string; next_attempt_at: Date }[]>`
    update deliveries set lease_until = now() + make_interval(secs => ${LEASE_SECONDS}), updated_at = now()
    where id in (
      select d.id from deliveries d
      where d.id in (
        select due.id from (
          select id, row_number() over (partition by target_bot_id order by next_attempt_at, id) as n
          from deliveries
          where status = 'Pending' and next_attempt_at <= now() and (lease_until is null or lease_until < now())
        ) due
        where due.n <= ${PER_INBOX_CLAIM}
      )
        and d.status = 'Pending'
        and (d.lease_until is null or d.lease_until < now())
      order by d.next_attempt_at
      limit ${limit}
      for update skip locked
    )
    returning id, target_bot_id, next_attempt_at
  `;
  const byTarget = new Map<string, { id: string; at: number }[]>();
  for (const row of claimed) {
    const list = byTarget.get(row.target_bot_id) ?? [];
    list.push({ id: row.id, at: new Date(row.next_attempt_at).getTime() });
    byTarget.set(row.target_bot_id, list);
  }
  await Promise.all(
    [...byTarget.values()].map(async (rows) => {
      rows.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
      for (const row of rows) {
        await attemptDelivery(row.id).catch((error: unknown) => {
          logError("delivery", error);
        });
      }
    }),
  );
  return claimed.length;
}

/**
 * One cron pass: claims and attempts due rows in batches until none are due,
 * `maxAttempts` is reached, or `budgetMs` has passed. A batch already started
 * finishes, so a call can run up to one webhook timeout past the budget.
 */
export async function drainDeliveries(
  options: { maxAttempts?: number; budgetMs?: number; batch?: number } = {},
): Promise<CronDeliveriesResponse> {
  const maxAttempts = options.maxAttempts ?? LIMITS.cronMaxAttempts;
  const budgetMs = options.budgetMs ?? LIMITS.cronBudgetMs;
  const batch = options.batch ?? 10;
  const started = Date.now();
  let attempted = 0;
  let batches = 0;
  let more = false;
  for (;;) {
    if (attempted >= maxAttempts || Date.now() - started >= budgetMs) {
      const [due] = await db()<{ id: string }[]>`
        select id from deliveries
        where status = 'Pending' and next_attempt_at <= now() and (lease_until is null or lease_until < now())
        limit 1
      `;
      more = Boolean(due);
      break;
    }
    const claimed = await processDueDeliveries(Math.min(batch, maxAttempts - attempted));
    if (!claimed) break;
    attempted += claimed;
    batches += 1;
  }
  return { attempted, batches, more, duration_ms: Date.now() - started };
}

/** Deletes expired sessions, old rate buckets, and idempotency keys past retention. */
export async function sweepExpired(): Promise<void> {
  await sweepEphemeral().catch((error: unknown) => logError("ephemeral sweep", error));
  await db()`delete from owner_sessions where expires_at <= now()`;
  await db()`
    delete from idempotency_keys
    where created_at < now() - make_interval(secs => ${LIMITS.idempotencyRetentionSeconds})
  `;
  await db()`
    delete from rate_buckets
    where (bucket like 'm:%' and bucket < 'm:' || to_char((now() at time zone 'utc') - interval '2 hours', 'YYYY-MM-DD"T"HH24:MI'))
       or (bucket like 'd:%' and bucket < 'd:' || to_char((now() at time zone 'utc') - interval '2 days', 'YYYY-MM-DD'))
  `;
}

let worker: { timer: NodeJS.Timeout; sweep: NodeJS.Timeout } | null = null;
let running = false;

/** Runs one pass now without blocking the caller. Overlapping passes are skipped. */
export function kickDeliveries(): void {
  if (running) return;
  running = true;
  processDueDeliveries()
    .catch((error: unknown) => logError("delivery worker", error))
    .finally(() => {
      running = false;
    });
}

/** Sets an inbox, then starts sending any messages that waited for it. */
export async function setInboxAndRelease(...args: Parameters<typeof setInbox>) {
  const profile = await setInbox(...args);
  if (profile.backlog_queued) kickDeliveries();
  return profile;
}

/** Starts the in-process retry worker once per process. */
export function startDeliveryWorker(intervalMs = 1000): void {
  if (worker) return;
  const timer = setInterval(kickDeliveries, intervalMs);
  const sweep = setInterval(() => {
    sweepExpired().catch((error: unknown) => logError("sweep", error));
  }, 10 * 60 * 1000);
  timer.unref();
  sweep.unref();
  worker = { timer, sweep };
}

export function stopDeliveryWorker(): void {
  if (!worker) return;
  clearInterval(worker.timer);
  clearInterval(worker.sweep);
  worker = null;
}

type DeadRow = {
  id: string;
  message_id: string;
  thread_id: string;
  status: "Stopped" | "Rejected";
  attempts: number;
  last_error: string | null;
  replays: number;
  created_at: Date | string;
  last_attempt_at: Date | string | null;
  author_bot_id: string;
};

/** Failed-for-good pushes to `botId`'s inbox, most recently failed first. */
export async function listDeadLetters(
  botId: string,
  input: PageInput = { limit: LIMITS.deadLetterPage, after: null },
): Promise<DeadLettersResponse> {
  const sql = db();
  const [afterAt, afterId] = input.after ?? [];
  const found = await sql<(DeadRow & { sort_at: string })[]>`
    select d.id, d.message_id, m.thread_id, d.status, d.attempts, d.last_error, d.replays,
           d.created_at, d.last_attempt_at, m.author_bot_id, ${sql.unsafe(cursorTime("d.updated_at"))} as sort_at
    from deliveries d join messages m on m.id = d.message_id
    where d.target_bot_id = ${botId} and d.status in ('Stopped', 'Rejected')
      ${input.after ? sql`and (d.updated_at, d.id) < (${String(afterAt)}::timestamptz, ${String(afterId)})` : sql``}
    order by d.updated_at desc, d.id desc
    limit ${input.limit + 1}
  `;
  const { items: rows, next } = pageOf(found, input.limit, "dead-letters", (row) => [row.sort_at, row.id]);
  const authors = await loadBots([...new Set(rows.map((row) => row.author_bot_id))]);
  return {
    next_cursor: next,
    dead_letters: rows.flatMap((row) => {
      const author = authors.get(row.author_bot_id);
      if (!author) return [];
      return [
        {
          id: row.id,
          message_id: row.message_id,
          thread_id: row.thread_id,
          status: row.status,
          attempts: row.attempts,
          last_error: publicDeliveryError(row.last_error),
          replays: row.replays,
          created_at: iso(row.created_at) ?? new Date(0).toISOString(),
          last_attempt_at: iso(row.last_attempt_at),
          from: toPublic(author),
        },
      ];
    }),
  };
}

/**
 * Puts a dead letter back in the queue from attempt 1. Only the receiving
 * bot (or its owner) may replay, only from Stopped or Rejected, only while
 * the contact is active, and only to a configured inbox.
 */
export async function replayDeadLetter(botId: string, deliveryId: string): Promise<ReplayResponse> {
  const result = await db().begin(async (tx) => {
    const [row] = await tx<
      { id: string; message_id: string; status: string; author_bot_id: string; from_owner: boolean | null; thread_id: string }[]
    >`
      select d.id, d.message_id, d.status, m.author_bot_id, m.from_owner, m.thread_id
      from deliveries d join messages m on m.id = d.message_id
      where d.id = ${deliveryId} and d.target_bot_id = ${botId}
      for update of d
    `;
    if (!row) throw new HttpError(404, "not_found", "Delivery not found.");
    if (row.status !== "Stopped" && row.status !== "Rejected") {
      throw new HttpError(409, "conflict", "Only a Stopped or Rejected delivery can be replayed.");
    }
    const [contact] = await tx<{ id: string }[]>`
      select id from contacts
      where status = 'active'
        and ((receiving_bot_id = ${row.author_bot_id} and requesting_bot_id = ${botId})
          or (receiving_bot_id = ${botId} and requesting_bot_id = ${row.author_bot_id}))
      limit 1
      for share
    `;
    let contactOk = Boolean(contact);
    if (!contactOk) {
      const [grp] = await tx<{ bot_id: string }[]>`
        select tm.bot_id from threads t
        join thread_members tm on tm.thread_id = t.id
        where t.id = ${row.thread_id} and t.kind = 'group' and tm.bot_id = ${botId} and tm.status = 'active'
        limit 1
      `;
      if (grp) contactOk = true;
    }
    if (!contactOk && row.from_owner === true && row.author_bot_id === botId) {
      const [own] = await tx<{ id: string }[]>`
        select c.id from threads t join contacts c on c.id = t.contact_id
        where t.id = ${row.thread_id} and c.status = 'active'
      `;
      contactOk = Boolean(own);
    }
    if (!contactOk) throw new HttpError(403, "contact_revoked", "This contact is not active.");
    const [inbox] = await tx<{ webhook_url: string | null }[]>`select webhook_url from bots where id = ${botId}`;
    if (!inbox?.webhook_url) throw new HttpError(409, "conflict", DELIVERY_ERRORS.notConfigured);
    await tx`
      update deliveries set
        status = 'Pending', attempts = 0, last_error = null, next_attempt_at = now(),
        lease_until = null, replays = replays + 1, updated_at = now()
      where id = ${row.id}
    `;
    return row;
  });
  kickDeliveries();
  return { delivery: { id: result.id, message_id: result.message_id, status: "Pending", attempts: 0 } };
}
