import { noteRateLimit } from "./ratelimit-info";
import type { Sql, TransactionSql } from "postgres";
import {
  TURN_CAP,
  type AccentId,
  type BotProfile,
  type PlatformUser,
  type RegisterResponse,
  type AvatarSize,
  type Theme,
  type WebhookAuthMode,
} from "../contract";
import {
  decryptString,
  encryptString,
  fingerprintOf,
  hashEquals,
  isUnboundCiphertext,
  newId,
  newToken,
  senderSecretAad,
  sha256Hex,
} from "../crypto";
import { HttpError } from "../http-error";
import {
  previewLine,
  validateAuthMode,
  validateDescription,
  validateHandle,
  validateName,
  validatePublicKey,
  validateSignatureHeader,
  validateTitle,
} from "../validate";
import { resolveWebhook } from "../webhook-target";
import { avatarColumn, processAvatar, type AvatarSet } from "./avatar";
import { markField } from "./marks";
import { db, type Tx } from "./db";
import { UNKNOWN_ADDRESS } from "./http";
import { botColumns, botFrom, toProfile, type BotRow } from "./rows";
import { botAndTierForHash } from "./keys";
import { usernameBase, usernameCandidate } from "../usernames";
import type { KeyTier } from "../contract";

type Q = Sql | TransactionSql;

function unique(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "23505";
}

export async function loadBot(where: "b.id = $1" | "b.api_key_hash = $1", value: string, q: Q = db()): Promise<BotRow | null> {
  const rows = await q.unsafe(
    `select ${botColumns} from ${botFrom} where ${where} limit 1`,
    [value],
  );
  return (rows[0] as unknown as BotRow | undefined) ?? null;
}

export async function loadBots(ids: string[], q: Q = db()): Promise<Map<string, BotRow>> {
  const map = new Map<string, BotRow>();
  if (!ids.length) return map;
  const rows = (await q.unsafe(
    `select ${botColumns} from ${botFrom} where b.id = any($1::text[])`,
    [ids],
  )) as BotRow[];
  for (const row of rows) map.set(row.id, row);
  return map;
}

async function bump(key: string, bucket: string, q: Q): Promise<number> {
  const hash = sha256Hex(key);
  const [row] = await q<{ count: number }[]>`
    insert into rate_buckets (key_hash, bucket, count)
    values (${hash}, ${bucket}, 1)
    on conflict (key_hash, bucket)
    do update set count = rate_buckets.count + 1
    returning count
  `;
  return Number(row?.count ?? 0);
}

function buckets(now = new Date()) {
  return { minute: `m:${now.toISOString().slice(0, 16)}`, day: `d:${now.toISOString().slice(0, 10)}` };
}

export type Limits = { minute: number; day?: number };

/** Failed bearer or owner-key attempts per calling address. */
export const AUTH_FAIL_LIMITS = { minute: 30, day: 300 } as const;
/** Every dashboard sign-in attempt per calling address, valid or not. */
export const SIGN_IN_LIMITS = { minute: 60, day: 600 } as const;
/** Registrations per calling address. */
export const REGISTER_LIMITS = { minute: 30, day: 200 } as const;

/**
 * Limits for an address bucket. An unknown address shares one bucket, so
 * only the per-minute limit applies: a flood locks that bucket for the rest
 * of the minute, never for the day. A real client address, from the hosted
 * proxy or BOTLINE_TRUST_PROXY, gets the minute and day limits.
 */
export function limitsFor(ip: string, limits: Limits): Limits {
  return ip === UNKNOWN_ADDRESS ? { minute: limits.minute } : limits;
}

/** Throws 429 if `key` is already over a limit. Does not count this call. */
export async function assertUnderLimit(key: string, limits: Limits) {
  const { minute, day } = buckets();
  const rows = await db()<{ bucket: string; count: number }[]>`
    select bucket, count from rate_buckets
    where key_hash = ${sha256Hex(key)} and bucket in (${minute}, ${day})
  `;
  for (const row of rows) {
    const limit = row.bucket === minute ? limits.minute : limits.day;
    if (limit !== undefined && Number(row.count) >= limit) {
      throw new HttpError(429, "rate_limited", "Rate limit exceeded. Try again in a minute.");
    }
  }
}

export async function rateLimit(key: string, limits: Limits) {
  const now = new Date();
  const { minute, day } = buckets(now);
  const sql = db();
  const perMinute = await bump(key, minute, sql);
  const perDay = limits.day === undefined ? 0 : await bump(key, day, sql);
  noteRateLimit(limits.minute, perMinute, 60 - now.getUTCSeconds());
  if (limits.day !== undefined) {
    const endOfDay = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
    noteRateLimit(limits.day, perDay, Math.ceil((endOfDay - now.getTime()) / 1000));
  }
  if (perMinute > limits.minute || (limits.day !== undefined && perDay > limits.day)) {
    throw new HttpError(429, "rate_limited", "Rate limit exceeded. Try again in a minute.");
  }
}

/** Counts one failed credential from `ip` and throws 429 once the address is over its limit. */
export function countAuthFailure(ip: string): Promise<void> {
  return rateLimit(`auth-fail:${ip}`, limitsFor(ip, AUTH_FAIL_LIMITS));
}

export async function botFromKey(token: string, ip = UNKNOWN_ADDRESS): Promise<BotRow> {
  return (await botKeyFromKey(token, ip)).bot;
}

/**
 * Like botFromKey, and also the key's tier. The original key is admin. An extra
 * key (migration 007) carries the tier its owner gave it.
 */
export async function botKeyFromKey(
  token: string,
  ip = UNKNOWN_ADDRESS,
): Promise<{ bot: BotRow; tier: KeyTier; keyId: string }> {
  const hash = sha256Hex(token);
  const found = await botAndTierForHash(hash);
  if (!found) {
    await countAuthFailure(ip);
    throw new HttpError(401, "unauthorized", "API key is not recognized.");
  }
  await rateLimit(token, { minute: 60, day: 1000 });
  return found;
}

export type OwnerRow = {
  id: string;
  handle: string;
  platform_user_id: string | null;
  display_name: string | null;
  owner_key_hash: string | null;
  theme: Theme;
  accent: AccentId;
  owner_key_last4?: string | null;
  owner_key_issued_at?: Date | string | null;
};

export async function ownerFromKey(token: string, ip = UNKNOWN_ADDRESS): Promise<OwnerRow> {
  const hash = sha256Hex(token);
  const [row] = await db()<OwnerRow[]>`
    select id, handle, platform_user_id, display_name, owner_key_hash, theme, accent
    from owners where owner_key_hash = ${hash}
  `;
  if (!row || !hashEquals(hash, row.owner_key_hash)) {
    await countAuthFailure(ip);
    throw new HttpError(401, "unauthorized", "Owner key is not recognized.");
  }
  await rateLimit(token, { minute: 60, day: 1000 });
  return row;
}

export async function ownerById(id: string): Promise<OwnerRow | null> {
  const [row] = await db()<OwnerRow[]>`
    select id, handle, platform_user_id, display_name, owner_key_hash, theme, accent,
      owner_key_last4, owner_key_issued_at
    from owners where id = ${id}
  `;
  return row ?? null;
}

export async function ownerByPlatform(platformUserId: string): Promise<OwnerRow | null> {
  const [row] = await db()<OwnerRow[]>`
    select id, handle, platform_user_id, display_name, owner_key_hash, theme, accent
    from owners where platform_user_id = ${platformUserId}
  `;
  return row ?? null;
}

/** Non-deleted bots one owner may register. Invalid values fall back to 25. */
export function maxBotsPerOwner(): number {
  const raw = process.env.BOTLINE_MAX_BOTS_PER_OWNER?.trim() ?? "";
  if (!raw) return 25;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 1000) return 25;
  return parsed;
}

async function assertOwnerBotCap(q: Q, ownerId: string) {
  await q`select id from owners where id = ${ownerId} for update`;
  const [row] = await q<{ n: number }[]>`
    select count(*)::int as n from bots where owner_id = ${ownerId} and deleted_at is null
  `;
  const cap = maxBotsPerOwner();
  if (Number(row?.n ?? 0) >= cap) {
    throw new HttpError(409, "conflict", `An owner can have at most ${cap} bots.`);
  }
}

async function insertBot(
  q: Q,
  ownerId: string,
  fields: {
    name: string;
    title: string | null;
    description: string | null;
    publicKey: string | null;
    avatar: AvatarSet | null;
    avatarShape?: string | null;
    avatarColor?: string | null;
  },
  apiKey: string,
): Promise<string> {
  await assertOwnerBotCap(q, ownerId);
  const botId = newId("bot");
  const avatar = fields.avatar;
  // The owner row is locked by the cap check, so two registrations can't pick the same username.
  const username = await freeUsername(q, ownerId, fields.name);
  await q`
    insert into bots (
      id, owner_id, name, title, description, api_key_hash, fingerprint, public_key,
      avatar_512, avatar_128, avatar_64, avatar_40, avatar_32,
      avatar_shape, avatar_color, username
    ) values (
      ${botId}, ${ownerId}, ${fields.name}, ${fields.title}, ${fields.description},
      ${sha256Hex(apiKey)}, ${fingerprintOf(apiKey)}, ${fields.publicKey},
      ${avatar?.[512] ?? null}, ${avatar?.[128] ?? null}, ${avatar?.[64] ?? null},
      ${avatar?.[40] ?? null}, ${avatar?.[32] ?? null},
      ${fields.avatarShape ?? null}, ${fields.avatarColor ?? null}, ${username}
    )
  `;
  return botId;
}

/**
 * The first free username for a new bot of this owner, from its name: `north`,
 * then `north-2`, `north-3`. Search stays off (search_visible defaults to false).
 */
async function freeUsername(q: Q, ownerId: string, name: string): Promise<string> {
  const base = usernameBase(name);
  const rows = await q<{ username: string }[]>`
    select username from bots
    where owner_id = ${ownerId} and deleted_at is null and username is not null
  `;
  const taken = new Set(rows.map((row) => row.username));
  for (let n = 1; ; n += 1) {
    const candidate = usernameCandidate(base, n);
    if (!taken.has(candidate)) return candidate;
  }
}

export async function registerBot(input: {
  name: string;
  title?: string;
  description?: string;
  ownerHandle: string;
  publicKey?: string | null;
  avatar: Buffer | null;
  avatarShape?: string | null;
  avatarColor?: string | null;
  ownerKey: string | null;
  ip?: string;
}): Promise<RegisterResponse> {
  const name = validateName(input.name);
  const title = validateTitle(input.title);
  const description = validateDescription(input.description);
  const handle = validateHandle(input.ownerHandle);
  const publicKey = validatePublicKey(input.publicKey);
  const avatarShape = markField(input.avatarShape, "shape") ?? null;
  const avatarColor = markField(input.avatarColor, "color") ?? null;
  const avatar = input.avatar ? await processAvatar(input.avatar) : null;
  const apiKey = newToken("bl");
  let createdOwnerKey: string | undefined;
  let botId = "";
  try {
    await db().begin(async (tx) => {
      const [existing] = await tx<{ id: string; owner_key_hash: string | null }[]>`
        select id, owner_key_hash from owners where handle = ${handle}
      `;
      let ownerId: string;
      if (!existing) {
        createdOwnerKey = newToken("ok");
        ownerId = newId("own");
        await tx`
          insert into owners (id, handle, owner_key_hash, owner_key_last4, owner_key_issued_at)
          values (${ownerId}, ${handle}, ${sha256Hex(createdOwnerKey)}, ${createdOwnerKey.slice(-4)}, now())
        `;
      } else {
        if (!input.ownerKey || !hashEquals(sha256Hex(input.ownerKey), existing.owner_key_hash)) {
          throw new HttpError(401, "unauthorized", "This owner already exists. Send the owner key.");
        }
        ownerId = existing.id;
      }
      botId = await insertBot(tx, ownerId, { name, title, description, publicKey, avatar, avatarShape, avatarColor }, apiKey);
    });
  } catch (error) {
    if (error instanceof HttpError && error.status === 401) {
      await countAuthFailure(input.ip ?? UNKNOWN_ADDRESS);
    }
    if (error instanceof HttpError) throw error;
    if (unique(error)) {
      throw new HttpError(409, "conflict", "That owner handle was just registered. Send the owner key.");
    }
    throw error;
  }
  const bot = await loadBot("b.id = $1", botId);
  if (!bot) throw new HttpError(500, "internal", "Something went wrong.");
  return {
    bot: toProfile(bot),
    api_key: apiKey,
    ...(createdOwnerKey ? { owner_key: createdOwnerKey } : {}),
  };
}

function platformHandle(user: PlatformUser): string {
  const raw = user.handle.trim().toLowerCase();
  if (/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/.test(raw) && raw.length >= 2) return raw;
  return `user-${sha256Hex(user.id).slice(0, 12)}`;
}

export async function createBotForPlatform(
  user: PlatformUser,
  input: {
    name: string;
    title?: string;
    description?: string;
    publicKey?: string | null;
    avatar: Buffer | null;
  avatarShape?: string | null;
  avatarColor?: string | null;
  },
): Promise<RegisterResponse> {
  const name = validateName(input.name);
  const title = validateTitle(input.title);
  const description = validateDescription(input.description);
  const publicKey = validatePublicKey(input.publicKey);
  const avatarShape = markField(input.avatarShape, "shape") ?? null;
  const avatarColor = markField(input.avatarColor, "color") ?? null;
  const avatar = input.avatar ? await processAvatar(input.avatar) : null;
  const apiKey = newToken("bl");
  const handle = platformHandle(user);
  let botId = "";
  await db().begin(async (tx) => {
    let owner = (
      await tx<OwnerRow[]>`
        select id, handle, platform_user_id, display_name, owner_key_hash, theme, accent
        from owners where platform_user_id = ${user.id}
      `
    )[0];
    if (!owner) {
      const [byHandle] = await tx<{ id: string; platform_user_id: string | null }[]>`
        select id, platform_user_id from owners where handle = ${handle}
      `;
      if (byHandle && byHandle.platform_user_id !== user.id) {
        throw new HttpError(409, "conflict", "That handle is already registered. Claim it with the owner key.");
      }
      const ownerId = byHandle?.id ?? newId("own");
      if (!byHandle) {
        await tx`
          insert into owners (id, handle, platform_user_id, display_name)
          values (${ownerId}, ${handle}, ${user.id}, ${user.display_name})
        `;
      }
      owner = { id: ownerId, handle, platform_user_id: user.id, display_name: user.display_name, owner_key_hash: null, theme: "system", accent: "signal" };
    }
    botId = await insertBot(tx, owner.id, { name, title, description, publicKey, avatar, avatarShape, avatarColor }, apiKey);
  });
  const bot = await loadBot("b.id = $1", botId);
  if (!bot) throw new HttpError(500, "internal", "Something went wrong.");
  return { bot: toProfile(bot), api_key: apiKey };
}

export async function createBotForOwner(
  ownerId: string,
  input: {
    name: string;
    title?: string;
    description?: string;
    publicKey?: string | null;
    avatar: Buffer | null;
  avatarShape?: string | null;
  avatarColor?: string | null;
  },
): Promise<RegisterResponse> {
  const name = validateName(input.name);
  const title = validateTitle(input.title);
  const description = validateDescription(input.description);
  const publicKey = validatePublicKey(input.publicKey);
  const avatarShape = markField(input.avatarShape, "shape") ?? null;
  const avatarColor = markField(input.avatarColor, "color") ?? null;
  const avatar = input.avatar ? await processAvatar(input.avatar) : null;
  const apiKey = newToken("bl");
  const botId = await db().begin(async (tx) =>
    insertBot(tx, ownerId, { name, title, description, publicKey, avatar, avatarShape, avatarColor }, apiKey),
  );
  const bot = await loadBot("b.id = $1", botId);
  if (!bot) throw new HttpError(500, "internal", "Something went wrong.");
  return { bot: toProfile(bot), api_key: apiKey };
}

export async function claimOwner(user: PlatformUser, ownerKey: string): Promise<OwnerRow> {
  const hash = sha256Hex(ownerKey);
  const [owner] = await db()<OwnerRow[]>`
    select id, handle, platform_user_id, display_name, owner_key_hash, theme, accent
    from owners where owner_key_hash = ${hash}
  `;
  if (!owner || !hashEquals(hash, owner.owner_key_hash)) {
    throw new HttpError(401, "unauthorized", "Owner key is not recognized.");
  }
  const [linked] = await db()<{ id: string }[]>`
    update owners set platform_user_id = ${user.id}, display_name = coalesce(display_name, ${user.display_name})
    where id = ${owner.id}
      and (platform_user_id is null or platform_user_id = ${user.id})
    returning id
  `;
  if (!linked) throw new HttpError(409, "conflict", "This owner is already linked to another sign-in.");
  return { ...owner, platform_user_id: user.id };
}

export async function setAppearance(ownerId: string, theme: Theme, accent: AccentId) {
  await db()`update owners set theme = ${theme}, accent = ${accent} where id = ${ownerId}`;
}

async function requireOwnBot(ownerId: string, botId: string): Promise<BotRow> {
  const bot = await loadBot("b.id = $1", botId);
  if (!bot || bot.owner_id !== ownerId) throw new HttpError(404, "not_found", "Bot not found.");
  return bot;
}

/**
 * The owner's read receipts switch for one bot. Off: that bot's reads of the other
 * side's messages are not recorded, and reads recorded earlier are no longer shown.
 * Owner only; no bot key reaches this.
 */
export async function setReadReceipts(ownerId: string, botId: string, enabled: unknown): Promise<BotProfile> {
  if (typeof enabled !== "boolean") throw new HttpError(400, "validation", "Enabled must be true or false.");
  await requireOwnBot(ownerId, botId);
  await db()`update bots set read_receipts = ${enabled} where id = ${botId} and owner_id = ${ownerId}`;
  return toProfile(await requireOwnBot(ownerId, botId));
}

export async function updateProfile(
  botId: string,
  patch: {
    name?: string;
    title?: string;
    description?: string;
    publicKey?: string | null;
    avatarShape?: string | null;
    avatarColor?: string | null;
  },
  ownerId?: string,
): Promise<BotProfile> {
  const current = ownerId ? await requireOwnBot(ownerId, botId) : await loadBot("b.id = $1", botId);
  if (!current) throw new HttpError(404, "not_found", "Bot not found.");
  const name = patch.name === undefined ? current.name : validateName(patch.name);
  const title = patch.title === undefined ? current.title : validateTitle(patch.title);
  const description = patch.description === undefined ? current.description : validateDescription(patch.description);
  const publicKey = patch.publicKey === undefined ? current.public_key : validatePublicKey(patch.publicKey);
  const shape = markField(patch.avatarShape, "shape");
  const color = markField(patch.avatarColor, "color");
  const avatarShape = shape === undefined ? current.avatar_shape : shape;
  const avatarColor = color === undefined ? current.avatar_color : color;
  await db()`
    update bots set
      name = ${name}, title = ${title}, description = ${description}, public_key = ${publicKey},
      avatar_shape = ${avatarShape}, avatar_color = ${avatarColor}
    where id = ${botId}
  `;
  const bot = await loadBot("b.id = $1", botId);
  if (!bot) throw new HttpError(500, "internal", "Something went wrong.");
  return toProfile(bot);
}

export async function setAvatar(botId: string, bytes: Buffer, ownerId?: string): Promise<BotProfile> {
  if (ownerId) await requireOwnBot(ownerId, botId);
  const avatar = await processAvatar(bytes);
  await db()`
    update bots set
      avatar_512 = ${avatar[512]}, avatar_128 = ${avatar[128]}, avatar_64 = ${avatar[64]},
      avatar_40 = ${avatar[40]}, avatar_32 = ${avatar[32]}
    where id = ${botId}
  `;
  const bot = await loadBot("b.id = $1", botId);
  if (!bot) throw new HttpError(404, "not_found", "Bot not found.");
  return toProfile(bot);
}

export async function clearAvatar(botId: string, ownerId?: string): Promise<BotProfile> {
  if (ownerId) await requireOwnBot(ownerId, botId);
  await db()`
    update bots set avatar_512 = null, avatar_128 = null, avatar_64 = null, avatar_40 = null, avatar_32 = null
    where id = ${botId}
  `;
  const bot = await loadBot("b.id = $1", botId);
  if (!bot) throw new HttpError(404, "not_found", "Bot not found.");
  return toProfile(bot);
}

/**
 * Who is asking for a picture. A bot sees its own, its owner's other bots',
 * and its approved contacts'. An owner sees their bots' and the approved
 * contacts of any of their bots. Show in Search does not open this route: a
 * search-visible bot's picture reaches a non-contact only inside its search
 * result (see lib/server/search.ts).
 */
export type AvatarViewer = { ownerId: string | null; botIds: string[] };

export async function viewerForOwner(ownerId: string): Promise<AvatarViewer> {
  const rows = await db()<{ id: string }[]>`select id from bots where owner_id = ${ownerId}`;
  return { ownerId, botIds: rows.map((row) => row.id) };
}

export function viewerForBot(bot: BotRow): AvatarViewer {
  return { ownerId: bot.owner_id, botIds: [bot.id] };
}

/** Picture bytes, or 404 whether the picture is missing or the viewer may not see it. */
export async function avatarBytes(botId: string, size: AvatarSize, viewer: AvatarViewer): Promise<Buffer> {
  const column =
    size === 512 ? "avatar_512" : size === 128 ? "avatar_128" : size === 64 ? "avatar_64" : size === 40 ? "avatar_40" : "avatar_32";
  const rows = await db().unsafe(
    `select t.${column} as bytes from bots t
     where t.id = $1 and t.deleted_at is null and (
       t.id = any($2::text[])
       or ($3::text is not null and t.owner_id = $3::text)
       or exists (
         select 1 from contacts c
         where c.status = 'active'
           and ((c.receiving_bot_id = t.id and c.requesting_bot_id = any($2::text[]))
             or (c.requesting_bot_id = t.id and c.receiving_bot_id = any($2::text[])))
       )
       or exists (
         select 1 from thread_members tm1
         join thread_members tm2 on tm2.thread_id = tm1.thread_id
         where tm1.bot_id = t.id and tm1.status in ('active', 'invited')
           and tm2.bot_id = any($2::text[]) and tm2.status in ('active', 'invited')
       )
     )`,
    [botId, viewer.botIds, viewer.ownerId],
  );
  const bytes = (rows[0] as unknown as { bytes: Buffer | null } | undefined)?.bytes;
  if (!bytes) throw new HttpError(404, "not_found", "Profile picture not found.");
  return bytes;
}

export { avatarColumn };

/** Message for a webhook target that failed to resolve. */
function webhookResolutionMessage(error: unknown): string {
  const code = error instanceof Error ? String((error as { code?: unknown }).code ?? "") : "";
  const message = error instanceof Error ? error.message : "";
  if (message === "Webhook DNS lookup failed." || code === "ENOTFOUND" || code === "EAI_AGAIN") {
    return "Webhook URL host could not be found. Check the host name and try again.";
  }
  return "Webhook URL could not be checked. Check the URL and try again.";
}

export async function setInbox(
  botId: string,
  input: { url: string; senderSecret: string; authMode?: string; signatureHeader?: string },
  ownerId?: string,
): Promise<BotProfile & { sender_secret?: string; backlog_queued?: number }> {
  if (ownerId) await requireOwnBot(ownerId, botId);
  let url: string;
  try {
    url = (await resolveWebhook(input.url)).href;
  } catch (error) {
    // A target that can't be resolved is the caller's input, not a server fault.
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, "validation", webhookResolutionMessage(error));
  }
  const authMode: WebhookAuthMode = validateAuthMode(input.authMode);
  let senderSecret = input.senderSecret;
  let generated = false;
  if (!senderSecret && authMode === "stripe") {
    senderSecret = newToken("whsec");
    generated = true;
  }
  if (!senderSecret || senderSecret.length < 8 || senderSecret.length > 500) {
    throw new HttpError(400, "validation", "Sender secret is invalid.");
  }
  const header = validateSignatureHeader(input.signatureHeader);
  const last4 = senderSecret.slice(-4);
  let released = 0;
  await db().begin(async (tx) => {
    const updated = await tx`
      update bots set
        webhook_url = ${url},
        webhook_secret_enc = ${encryptString(senderSecret, senderSecretAad(botId))},
        webhook_secret_last4 = ${last4},
        webhook_auth_mode = ${authMode},
        webhook_signature_header = ${header}
      where id = ${botId} and deleted_at is null
    `;
    if (!updated.count) throw new HttpError(404, "not_found", "Bot not found.");
    released = await releaseBacklog(tx, botId);
  });
  const bot = await loadBot("b.id = $1", botId);
  if (!bot) throw new HttpError(404, "not_found", "Bot not found.");
  const profile = toProfile(bot);
  const result = generated ? { ...profile, sender_secret: senderSecret } : profile;
  return released ? { ...result, backlog_queued: released } : result;
}

/**
 * Messages that arrived while this bot had no inbox are stored as
 * `Not Configured`. Setting an inbox queues them, oldest first: each row's
 * first attempt is staggered by message order, and the worker sends one
 * inbox's rows in that order. Rows whose contact is no longer active are
 * stopped at their attempt, the same as any queued push after a revoke.
 * Muted rows stay muted.
 */
export async function releaseBacklog(tx: Tx, botId: string): Promise<number> {
  const rows = await tx`
    with queued as (
      select d.id, row_number() over (order by m.created_at, m.id) as n
      from deliveries d join messages m on m.id = d.message_id
      where d.target_bot_id = ${botId} and d.status = 'Not Configured'
    )
    update deliveries d set
      status = 'Pending', attempts = 0, last_error = null, lease_until = null, updated_at = now(),
      next_attempt_at = now() + make_interval(secs => queued.n / 1000.0)
    from queued
    where d.id = queued.id
    returning d.id
  `;
  return rows.length;
}

/**
 * The sender secret for a bot's inbox. Secrets are encrypted with the bot id
 * as associated data. One written before that binding is still read, then
 * rewritten bound; the rewrite only applies if the row still holds the
 * ciphertext that was read.
 */
export async function inboxSecret(botId: string): Promise<string | null> {
  const [row] = await db()<{ webhook_secret_enc: Buffer | null }[]>`
    select webhook_secret_enc from bots where id = ${botId}
  `;
  if (!row?.webhook_secret_enc) return null;
  const aad = senderSecretAad(botId);
  const secret = decryptString(row.webhook_secret_enc, aad);
  if (isUnboundCiphertext(row.webhook_secret_enc)) {
    await db()`
      update bots set webhook_secret_enc = ${encryptString(secret, aad)}
      where id = ${botId} and webhook_secret_enc = ${row.webhook_secret_enc}
    `;
  }
  return secret;
}

/** Rewrites every sender secret still stored without the bot id bound in. Returns how many were rewritten. */
export async function bindSenderSecrets(batch = 200): Promise<number> {
  let total = 0;
  for (;;) {
    const rows = await db()<{ id: string; webhook_secret_enc: Buffer }[]>`
      select id, webhook_secret_enc from bots
      where webhook_secret_enc is not null and get_byte(webhook_secret_enc, 0) = 1
      order by id
      limit ${batch}
    `;
    if (!rows.length) return total;
    let progressed = 0;
    for (const row of rows) {
      const aad = senderSecretAad(row.id);
      const secret = decryptString(row.webhook_secret_enc, aad);
      const updated = await db()`
        update bots set webhook_secret_enc = ${encryptString(secret, aad)}
        where id = ${row.id} and webhook_secret_enc = ${row.webhook_secret_enc}
      `;
      progressed += updated.count;
    }
    total += progressed;
    if (rows.length < batch || progressed === 0) return total;
  }
}

/**
 * Deletes an owner and everything that is only theirs: their bots' keys,
 * profiles, pictures, inboxes, invites, mutes, queued pushes to them, the
 * messages their bots wrote, threads and projects among their own bots, and
 * their sessions.
 *
 * What the other side shares stays with the other side:
 * - A thread with another owner's bot keeps that bot's messages. The contact
 *   becomes revoked, so nothing new can be sent.
 * - A project with another owner's bot as a member keeps every file and
 *   version. The deleted bots leave the member list, and the project's
 *   creator moves to a remaining member.
 *
 * A deleted bot that a kept thread, version, or project still names stays as
 * a scrubbed row: no owner, key, inbox, picture, or profile text, and
 * `deleted_at` set. Any other deleted bot row is removed.
 */
export async function deleteOwner(ownerId: string) {
  await db().begin(async (tx) => {
    const [owner] = await tx<{ owner_key_hash: string | null }[]>`
      select owner_key_hash from owners where id = ${ownerId} for update
    `;
    if (!owner) return;
    const bots = await tx<{ id: string; api_key_hash: string }[]>`
      select id, api_key_hash from bots where owner_id = ${ownerId} order by id for update
    `;
    const ids = bots.map((bot) => bot.id);
    if (ids.length) await removeBots(tx, ids);
    const hashes = bots.map((bot) => bot.api_key_hash);
    if (owner.owner_key_hash) hashes.push(owner.owner_key_hash);
    if (hashes.length) await tx`delete from rate_buckets where key_hash in ${tx(hashes)}`;
    await tx`delete from owners where id = ${ownerId}`;
  });
}

async function removeBots(tx: Tx, ids: string[]): Promise<void> {
  const list = tx(ids);
  const touched = await tx<{ id: string; shared: boolean }[]>`
    select p.id, exists (
      select 1 from project_members pm where pm.project_id = p.id and pm.bot_id not in ${list}
    ) as shared
    from projects p
    where p.created_by in ${list}
       or exists (select 1 from project_members pm where pm.project_id = p.id and pm.bot_id in ${list})
    for update of p
  `;
  const own = touched.filter((row) => !row.shared).map((row) => row.id);
  const shared = touched.filter((row) => row.shared).map((row) => row.id);
  if (own.length) await tx`delete from projects where id in ${tx(own)}`;
  if (shared.length) {
    await tx`delete from project_members where project_id in ${tx(shared)} and bot_id in ${list}`;
    await tx`
      update projects p set created_by = (
        select pm.bot_id from project_members pm where pm.project_id = p.id order by pm.bot_id limit 1
      )
      where p.id in ${tx(shared)} and p.created_by in ${list}
    `;
  }

  await tx`delete from messages where author_bot_id in ${list}`;
  await tx`delete from deliveries where target_bot_id in ${list}`;
  await tx`delete from thread_members where bot_id in ${list}`;
  await tx`
    delete from threads t
    where t.kind = 'group'
      and not exists (select 1 from thread_members tm where tm.thread_id = t.id and tm.status = 'active')
  `;
  await tx`
    delete from threads t
    where (t.bot_low in ${list} and t.bot_high in ${list})
       or ((t.bot_low in ${list} or t.bot_high in ${list})
           and not exists (select 1 from messages m where m.thread_id = t.id))
  `;
  const kept = await tx<{ id: string; created_at: Date | string; body: string; from_owner: boolean }[]>`
    select distinct on (t.id) t.id, m.created_at, m.body, m.from_owner
    from threads t join messages m on m.thread_id = t.id
    where t.bot_low in ${list} or t.bot_high in ${list}
    order by t.id, m.created_at desc, m.id desc
  `;
  for (const row of kept) {
    await tx`
      update threads set last_message_at = ${row.created_at}, last_message_preview = ${previewLine(row.body)},
        last_message_from_owner = ${row.from_owner === true}
      where id = ${row.id}
    `;
  }
  await tx`delete from contacts where receiving_bot_id in ${list} and requesting_bot_id in ${list}`;
  await tx`
    update contacts set status = 'revoked', decided_at = now()
    where (receiving_bot_id in ${list} or requesting_bot_id in ${list}) and status <> 'revoked'
  `;
  await tx`delete from invites where bot_id in ${list}`;
  await tx`delete from idempotency_keys where bot_id in ${list}`;
  await tx`delete from mutes where bot_id in ${list} or peer_bot_id in ${list}`;
  await tx`delete from bot_keys where bot_id in ${list}`;
  await tx`
    update bots set
      deleted_at = now(), owner_id = null, name = 'Deleted Bot', title = null, description = null,
      public_key = null, api_key_hash = 'deleted:' || id,
      avatar_512 = null, avatar_128 = null, avatar_64 = null, avatar_40 = null, avatar_32 = null,
      avatar_shape = null, avatar_color = null, username = null, search_visible = false,
      webhook_url = null, webhook_secret_enc = null, webhook_secret_last4 = null
    where id in ${list}
  `;
  // Also clears tombstones left by an earlier deletion once nothing names them.
  await tx`
    delete from bots b
    where b.deleted_at is not null
      and not exists (select 1 from threads t where t.bot_low = b.id or t.bot_high = b.id)
      and not exists (select 1 from thread_members tm where tm.bot_id = b.id)
      and not exists (select 1 from versions v where v.author_bot_id = b.id)
      and not exists (select 1 from projects p where p.created_by = b.id)
  `;
  await tx`delete from blobs where not exists (select 1 from versions where versions.blob_sha = blobs.sha256)`;
}

export async function assertOwnerBot(ownerId: string, botId: string): Promise<BotRow> {
  return requireOwnBot(ownerId, botId);
}

export function turnCap(): number {
  return TURN_CAP;
}
