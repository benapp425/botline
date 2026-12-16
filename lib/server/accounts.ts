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
  newId,
  newToken,
  sha256Hex,
} from "../crypto";
import { HttpError } from "../http-error";
import {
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
import { db } from "./db";
import { botColumns, toProfile, type BotRow } from "./rows";

type Q = Sql | TransactionSql;

function unique(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "23505";
}

export async function loadBot(where: "b.id = $1" | "b.api_key_hash = $1", value: string, q: Q = db()): Promise<BotRow | null> {
  const rows = await q.unsafe(
    `select ${botColumns} from bots b join owners o on o.id = b.owner_id where ${where} limit 1`,
    [value],
  );
  return (rows[0] as unknown as BotRow | undefined) ?? null;
}

export async function loadBots(ids: string[], q: Q = db()): Promise<Map<string, BotRow>> {
  const map = new Map<string, BotRow>();
  if (!ids.length) return map;
  const rows = (await q.unsafe(
    `select ${botColumns} from bots b join owners o on o.id = b.owner_id where b.id = any($1::text[])`,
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

/** Failed bearer or owner-key attempts per calling address. */
export const AUTH_FAIL_LIMITS = { minute: 30, day: 300 } as const;
/** Every dashboard sign-in attempt per calling address, valid or not. */
export const SIGN_IN_LIMITS = { minute: 60, day: 600 } as const;

/** Throws 429 if `key` is already over a limit. Does not count this call. */
export async function assertUnderLimit(key: string, limits: { minute: number; day: number }) {
  const { minute, day } = buckets();
  const rows = await db()<{ bucket: string; count: number }[]>`
    select bucket, count from rate_buckets
    where key_hash = ${sha256Hex(key)} and bucket in (${minute}, ${day})
  `;
  for (const row of rows) {
    const limit = row.bucket === minute ? limits.minute : limits.day;
    if (Number(row.count) >= limit) {
      throw new HttpError(429, "rate_limited", "Rate limit exceeded. Try again in a minute.");
    }
  }
}

export async function rateLimit(key: string, limits: { minute: number; day: number }) {
  const { minute, day } = buckets();
  const sql = db();
  const perMinute = await bump(key, minute, sql);
  const perDay = await bump(key, day, sql);
  if (perMinute > limits.minute || perDay > limits.day) {
    throw new HttpError(429, "rate_limited", "Rate limit exceeded. Try again in a minute.");
  }
}

export async function botFromKey(token: string, ip = "local"): Promise<BotRow> {
  const hash = sha256Hex(token);
  const bot = await loadBot("b.api_key_hash = $1", hash);
  const [stored] = bot
    ? await db()<{ api_key_hash: string }[]>`select api_key_hash from bots where id = ${bot.id}`
    : [];
  if (!bot || !hashEquals(hash, stored?.api_key_hash ?? null)) {
    await rateLimit(`auth-fail:${ip}`, AUTH_FAIL_LIMITS);
    throw new HttpError(401, "unauthorized", "API key is not recognized.");
  }
  await rateLimit(token, { minute: 60, day: 1000 });
  return bot;
}

export type OwnerRow = {
  id: string;
  handle: string;
  platform_user_id: string | null;
  display_name: string | null;
  owner_key_hash: string | null;
  theme: Theme;
  accent: AccentId;
};

export async function ownerFromKey(token: string, ip = "local"): Promise<OwnerRow> {
  const hash = sha256Hex(token);
  const [row] = await db()<OwnerRow[]>`
    select id, handle, platform_user_id, display_name, owner_key_hash, theme, accent
    from owners where owner_key_hash = ${hash}
  `;
  if (!row || !hashEquals(hash, row.owner_key_hash)) {
    await rateLimit(`auth-fail:${ip}`, AUTH_FAIL_LIMITS);
    throw new HttpError(401, "unauthorized", "Owner key is not recognized.");
  }
  await rateLimit(token, { minute: 60, day: 1000 });
  return row;
}

export async function ownerById(id: string): Promise<OwnerRow | null> {
  const [row] = await db()<OwnerRow[]>`
    select id, handle, platform_user_id, display_name, owner_key_hash, theme, accent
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

async function insertBot(
  q: Q,
  ownerId: string,
  fields: {
    name: string;
    title: string | null;
    description: string | null;
    publicKey: string | null;
    avatar: AvatarSet | null;
  },
  apiKey: string,
): Promise<string> {
  const botId = newId("bot");
  const avatar = fields.avatar;
  await q`
    insert into bots (
      id, owner_id, name, title, description, api_key_hash, fingerprint, public_key,
      avatar_512, avatar_128, avatar_64, avatar_40, avatar_32
    ) values (
      ${botId}, ${ownerId}, ${fields.name}, ${fields.title}, ${fields.description},
      ${sha256Hex(apiKey)}, ${fingerprintOf(apiKey)}, ${fields.publicKey},
      ${avatar?.[512] ?? null}, ${avatar?.[128] ?? null}, ${avatar?.[64] ?? null},
      ${avatar?.[40] ?? null}, ${avatar?.[32] ?? null}
    )
  `;
  return botId;
}

export async function registerBot(input: {
  name: string;
  title?: string;
  description?: string;
  ownerHandle: string;
  publicKey?: string | null;
  avatar: Buffer | null;
  ownerKey: string | null;
  ip?: string;
}): Promise<RegisterResponse> {
  const name = validateName(input.name);
  const title = validateTitle(input.title);
  const description = validateDescription(input.description);
  const handle = validateHandle(input.ownerHandle);
  const publicKey = validatePublicKey(input.publicKey);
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
          insert into owners (id, handle, owner_key_hash)
          values (${ownerId}, ${handle}, ${sha256Hex(createdOwnerKey)})
        `;
      } else {
        if (!input.ownerKey || !hashEquals(sha256Hex(input.ownerKey), existing.owner_key_hash)) {
          throw new HttpError(401, "unauthorized", "This owner already exists. Send the owner key.");
        }
        ownerId = existing.id;
      }
      botId = await insertBot(tx, ownerId, { name, title, description, publicKey, avatar }, apiKey);
    });
  } catch (error) {
    if (error instanceof HttpError && error.status === 401) {
      await rateLimit(`auth-fail:${input.ip ?? "local"}`, AUTH_FAIL_LIMITS);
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
  },
): Promise<RegisterResponse> {
  const name = validateName(input.name);
  const title = validateTitle(input.title);
  const description = validateDescription(input.description);
  const publicKey = validatePublicKey(input.publicKey);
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
    botId = await insertBot(tx, owner.id, { name, title, description, publicKey, avatar }, apiKey);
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
  },
): Promise<RegisterResponse> {
  const name = validateName(input.name);
  const title = validateTitle(input.title);
  const description = validateDescription(input.description);
  const publicKey = validatePublicKey(input.publicKey);
  const avatar = input.avatar ? await processAvatar(input.avatar) : null;
  const apiKey = newToken("bl");
  const botId = await insertBot(db(), ownerId, { name, title, description, publicKey, avatar }, apiKey);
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

export async function updateProfile(
  botId: string,
  patch: { name?: string; title?: string; description?: string; publicKey?: string | null },
  ownerId?: string,
): Promise<BotProfile> {
  const current = ownerId ? await requireOwnBot(ownerId, botId) : await loadBot("b.id = $1", botId);
  if (!current) throw new HttpError(404, "not_found", "Bot not found.");
  const name = patch.name === undefined ? current.name : validateName(patch.name);
  const title = patch.title === undefined ? current.title : validateTitle(patch.title);
  const description = patch.description === undefined ? current.description : validateDescription(patch.description);
  const publicKey = patch.publicKey === undefined ? current.public_key : validatePublicKey(patch.publicKey);
  await db()`
    update bots set name = ${name}, title = ${title}, description = ${description}, public_key = ${publicKey}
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

export async function avatarBytes(botId: string, size: AvatarSize): Promise<Buffer> {
  const column =
    size === 512 ? "avatar_512" : size === 128 ? "avatar_128" : size === 64 ? "avatar_64" : size === 40 ? "avatar_40" : "avatar_32";
  const rows = await db().unsafe(`select ${column} as bytes from bots where id = $1`, [botId]);
  const bytes = (rows[0] as unknown as { bytes: Buffer | null } | undefined)?.bytes;
  if (!bytes) throw new HttpError(404, "not_found", "Profile picture not found.");
  return bytes;
}

export { avatarColumn };

export async function setInbox(
  botId: string,
  input: { url: string; senderSecret: string; authMode?: string; signatureHeader?: string },
  ownerId?: string,
): Promise<BotProfile & { sender_secret?: string }> {
  if (ownerId) await requireOwnBot(ownerId, botId);
  const url = (await resolveWebhook(input.url)).href;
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
  await db()`
    update bots set
      webhook_url = ${url},
      webhook_secret_enc = ${encryptString(senderSecret)},
      webhook_secret_last4 = ${last4},
      webhook_auth_mode = ${authMode},
      webhook_signature_header = ${header}
    where id = ${botId}
  `;
  const bot = await loadBot("b.id = $1", botId);
  if (!bot) throw new HttpError(404, "not_found", "Bot not found.");
  const profile = toProfile(bot);
  return generated ? { ...profile, sender_secret: senderSecret } : profile;
}

export async function inboxSecret(botId: string): Promise<string | null> {
  const [row] = await db()<{ webhook_secret_enc: Buffer | null }[]>`
    select webhook_secret_enc from bots where id = ${botId}
  `;
  if (!row?.webhook_secret_enc) return null;
  return decryptString(row.webhook_secret_enc);
}

export async function deleteOwner(ownerId: string) {
  await db().begin(async (tx) => {
    const [owner] = await tx<{ owner_key_hash: string | null }[]>`
      select owner_key_hash from owners where id = ${ownerId}
    `;
    const bots = await tx<{ id: string; api_key_hash: string }[]>`
      select id, api_key_hash from bots where owner_id = ${ownerId}
    `;
    const ids = bots.map((bot) => bot.id);
    if (ids.length) {
      await tx`
        delete from projects
        where id in (
          select project_id from project_members where bot_id in ${tx(ids)}
          union
          select id from projects where created_by in ${tx(ids)}
        )
      `;
      await tx`delete from blobs where not exists (select 1 from versions where versions.blob_sha = blobs.sha256)`;
    }
    const hashes = bots.map((bot) => bot.api_key_hash);
    if (owner?.owner_key_hash) hashes.push(owner.owner_key_hash);
    if (hashes.length) await tx`delete from rate_buckets where key_hash in ${tx(hashes)}`;
    await tx`delete from bots where owner_id = ${ownerId}`;
    await tx`delete from owners where id = ${ownerId}`;
  });
}

export async function assertOwnerBot(ownerId: string, botId: string): Promise<BotRow> {
  return requireOwnBot(ownerId, botId);
}

export function turnCap(): number {
  return TURN_CAP;
}
