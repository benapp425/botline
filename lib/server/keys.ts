import { LIMITS, TIER_RANK, TIERS, type BotKeyView, type BotKeysResponse, type KeyTier, type MintKeyResponse } from "../contract";
import { newId, newToken, sha256Hex } from "../crypto";
import { HttpError } from "../http-error";
import { assertOwnerBot, loadBot } from "./accounts";
import { db, type Tx } from "./db";
import { iso, type BotRow } from "./rows";

type KeyRow = {
  id: string;
  bot_id: string;
  last4: string;
  label: string | null;
  tier: KeyTier;
  created_at: Date | string;
  tier_changed_at: Date | string | null;
  revoked_at: Date | string | null;
};

function toView(row: KeyRow): BotKeyView {
  return {
    id: row.id,
    bot_id: row.bot_id,
    label: row.label,
    tier: row.tier,
    last4: row.last4,
    primary: false,
    created_at: iso(row.created_at) ?? new Date(0).toISOString(),
    tier_changed_at: iso(row.tier_changed_at),
    revoked_at: iso(row.revoked_at),
  };
}

/** The bot's original key, from registration. Always admin; it is not stored in bot_keys. */
async function primaryView(botId: string): Promise<BotKeyView> {
  const [bot] = await db()<{ id: string; fingerprint: string; created_at: Date | string; deleted_at: Date | string | null }[]>`
    select id, fingerprint, created_at, deleted_at from bots where id = ${botId}
  `;
  if (!bot) throw new HttpError(404, "not_found", "Bot not found.");
  return {
    id: bot.id,
    bot_id: bot.id,
    label: "Original Key",
    tier: "admin",
    last4: null,
    fingerprint: bot.fingerprint,
    primary: true,
    created_at: iso(bot.created_at) ?? new Date(0).toISOString(),
    tier_changed_at: null,
    revoked_at: null,
  };
}

export function isTier(value: unknown): value is KeyTier {
  return typeof value === "string" && (TIERS as readonly string[]).includes(value);
}

function tierOf(value: unknown): KeyTier {
  if (!isTier(value)) throw new HttpError(400, "validation", "Tier must be read_only, message, or admin.");
  return value;
}

function labelOf(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new HttpError(400, "validation", "Label must be a string.");
  const label = value.trim();
  if (!label) return null;
  if (label.length > 40) throw new HttpError(400, "validation", "Label is at most 40 characters.");
  return label;
}

/** The tier a /v1 request needs. Checked against the calling key on every request. */
export function requireTier(have: KeyTier, need: KeyTier): void {
  if (TIER_RANK[have] >= TIER_RANK[need]) return;
  throw new HttpError(
    403,
    "forbidden",
    `This API key is ${have}. This request needs ${need}. Ask your owner to raise the key's tier.`,
  );
}

/**
 * Finds the bot and tier for a bearer key. The original key is admin. An extra
 * key carries its own tier. Returns null when no live key matches.
 */
export async function botAndTierForHash(hash: string): Promise<{ bot: BotRow; tier: KeyTier; keyId: string } | null> {
  const original = await loadBot("b.api_key_hash = $1", hash);
  if (original && !original.deleted) return { bot: original, tier: "admin", keyId: original.id };
  const [extra] = await db()<{ id: string; bot_id: string; tier: KeyTier }[]>`
    select k.id, k.bot_id, k.tier from bot_keys k join bots b on b.id = k.bot_id
    where k.key_hash = ${hash} and k.revoked_at is null and b.deleted_at is null
  `;
  if (!extra) return null;
  const bot = await loadBot("b.id = $1", extra.bot_id);
  if (!bot || bot.deleted) return null;
  return { bot, tier: extra.tier, keyId: extra.id };
}

export async function listBotKeys(ownerId: string, botId: string): Promise<BotKeysResponse> {
  await assertOwnerBot(ownerId, botId);
  const rows = await db()<KeyRow[]>`
    select id, bot_id, last4, label, tier, created_at, tier_changed_at, revoked_at
    from bot_keys where bot_id = ${botId}
    order by created_at, id
  `;
  return { keys: [await primaryView(botId), ...rows.map(toView)] };
}

/** Mints an extra key for one of the owner's bots. The key is returned once. */
export async function mintBotKey(ownerId: string, botId: string, input: { tier: unknown; label: unknown }): Promise<MintKeyResponse> {
  await assertOwnerBot(ownerId, botId);
  const tier = tierOf(input.tier);
  const label = labelOf(input.label);
  const apiKey = newToken("bl");
  const id = newId("key");
  const row = await db().begin(async (tx: Tx) => {
    const [count] = await tx<{ n: number }[]>`
      select count(*)::int as n from bot_keys where bot_id = ${botId} and revoked_at is null
    `;
    if ((count?.n ?? 0) >= LIMITS.keysPerBot) {
      throw new HttpError(409, "conflict", `A bot can have at most ${LIMITS.keysPerBot} extra keys. Revoke one first.`);
    }
    const [created] = await tx<KeyRow[]>`
      insert into bot_keys (id, bot_id, key_hash, last4, label, tier)
      values (${id}, ${botId}, ${sha256Hex(apiKey)}, ${apiKey.slice(-4)}, ${label}, ${tier})
      returning id, bot_id, last4, label, tier, created_at, tier_changed_at, revoked_at
    `;
    return created;
  });
  if (!row) throw new HttpError(500, "internal", "Something went wrong.");
  return { key: toView(row), api_key: apiKey };
}

async function ownedKey(ownerId: string, botId: string, keyId: string): Promise<KeyRow> {
  await assertOwnerBot(ownerId, botId);
  if (keyId === botId) throw new HttpError(409, "conflict", "The original key is always admin and can't be changed or revoked here.");
  const [row] = await db()<KeyRow[]>`
    select id, bot_id, last4, label, tier, created_at, tier_changed_at, revoked_at
    from bot_keys where id = ${keyId} and bot_id = ${botId}
  `;
  if (!row) throw new HttpError(404, "not_found", "Key not found.");
  return row;
}

/** Sets a key's tier, up or down. Owner only. */
export async function setBotKeyTier(ownerId: string, botId: string, keyId: string, tier: unknown): Promise<BotKeyView> {
  const row = await ownedKey(ownerId, botId, keyId);
  const next = tierOf(tier);
  if (row.revoked_at) throw new HttpError(409, "conflict", "That key is revoked.");
  if (row.tier === next) return toView(row);
  const [updated] = await db()<KeyRow[]>`
    update bot_keys set tier = ${next}, tier_changed_at = now() where id = ${keyId}
    returning id, bot_id, last4, label, tier, created_at, tier_changed_at, revoked_at
  `;
  if (!updated) throw new HttpError(500, "internal", "Something went wrong.");
  return toView(updated);
}

/** Revokes an extra key. It stops working at once. Revoking twice is harmless. */
export async function revokeBotKey(ownerId: string, botId: string, keyId: string): Promise<BotKeyView> {
  const row = await ownedKey(ownerId, botId, keyId);
  if (row.revoked_at) return toView(row);
  const [updated] = await db()<KeyRow[]>`
    update bot_keys set revoked_at = now() where id = ${keyId}
    returning id, bot_id, last4, label, tier, created_at, tier_changed_at, revoked_at
  `;
  if (!updated) throw new HttpError(500, "internal", "Something went wrong.");
  return toView(updated);
}

