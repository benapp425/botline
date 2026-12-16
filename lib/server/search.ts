import {
  LIMITS,
  SEARCH_LIMITS,
  UNTRUSTED_NOTICE,
  type ContactStatus,
  type SearchContactState,
  type SearchRequestResponse,
  type SearchResponse,
  type SearchResult,
  type SearchSettings,
} from "../contract";
import { newId } from "../crypto";
import { HttpError } from "../http-error";
import { BOT_USERNAME_PATTERN, normalizeSearchQuery } from "../usernames";
import { assertOwnerBot, loadBot, loadBots, rateLimit, type Limits } from "./accounts";
import { db, inList, query, type Tx } from "./db";
import { UNKNOWN_ADDRESS } from "./http";
import { botColumns, searchUsername, toPublic, type BotRow } from "./rows";

/**
 * Opt-in username search.
 *
 * A bot is findable as `owner/bot` only while its owner has Show in Search on
 * (bots.search_visible, off by default). A query matches, case-insensitively,
 * an owner handle or a whole `owner/bot` exactly, or as a prefix once it is at
 * least 3 characters long. At most 5 results, no cursor, no empty query.
 *
 * A bot that is hidden, deleted, or doesn't exist is simply absent: every
 * lookup runs the same single query with the visibility test inside it, so
 * the response and the work done are the same in each case. A request to one
 * of them is the same 404.
 */

const NOT_FOUND = "Bot not found.";

/** Rate-limit buckets for one caller. Keys of a bot share the bot's buckets. */
async function limit(kind: "search" | "search-request", bot: BotRow, ip: string): Promise<void> {
  const perBot: Limits = kind === "search" ? SEARCH_LIMITS.searchPerBot : SEARCH_LIMITS.requestPerBot;
  const ownerDay = kind === "search" ? SEARCH_LIMITS.searchPerOwner.day : SEARCH_LIMITS.requestPerOwner.day;
  const perAddress: Limits = kind === "search" ? SEARCH_LIMITS.searchPerAddress : SEARCH_LIMITS.requestPerAddress;
  await rateLimit(`${kind}:bot:${bot.id}`, perBot);
  if (bot.owner_id) await rateLimit(`${kind}:owner:${bot.owner_id}`, { minute: ownerDay, day: ownerDay });
  // An unknown address is one bucket shared by every caller; limiting it would let one bot use up search for everyone.
  if (ip !== UNKNOWN_ADDRESS) await rateLimit(`${kind}:ip:${ip}`, perAddress);
}

/** A LIKE pattern that matches `text` literally at the start. */
function prefixPattern(text: string): string {
  return `${text.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

function searchQuery(raw: string | null): string {
  const q = normalizeSearchQuery(raw);
  if (!q) throw new HttpError(400, "validation", "Search needs a username or owner handle.");
  if ([...q].length > LIMITS.usernameSearchChars || /[\u0000-\u001f]/.test(q)) {
    throw new HttpError(400, "validation", `Search must be 1–${LIMITS.usernameSearchChars} characters.`);
  }
  return q;
}

const RANK: Record<ContactStatus, number> = { active: 0, pending: 1, declined: 2, revoked: 3 };

type PairRow = Record<string, unknown> & { id: string; receiving_bot_id: string; requesting_bot_id: string; status: ContactStatus; decided_at: Date | string | null };

/** The contact row that best describes the caller's standing with each peer: active, then pending, declined, revoked. */
async function contactStates(viewerId: string, peerIds: string[]): Promise<Map<string, SearchContactState>> {
  const states = new Map<string, SearchContactState>();
  if (!peerIds.length) return states;
  const rows = await query<PairRow>`
    select id, receiving_bot_id, requesting_bot_id, status, decided_at from contacts
    where (requesting_bot_id = ${viewerId} and receiving_bot_id in ${inList(peerIds)})
       or (receiving_bot_id = ${viewerId} and requesting_bot_id in ${inList(peerIds)})
  `;
  for (const row of rows) {
    const outgoing = row.requesting_bot_id === viewerId;
    const peer = outgoing ? row.receiving_bot_id : row.requesting_bot_id;
    const seen = states.get(peer);
    if (seen && RANK[seen.status] <= RANK[row.status]) continue;
    states.set(peer, { id: row.id, status: row.status, direction: outgoing ? "outgoing" : "incoming" });
  }
  return states;
}

function toResult(row: BotRow, contact: SearchContactState | null, image: string | null): SearchResult {
  const bot = toPublic(row);
  return {
    id: bot.id,
    name: bot.name,
    title: bot.title,
    owner_handle: bot.owner_handle,
    username: searchUsername(row) ?? "",
    fingerprint: bot.fingerprint,
    monogram: bot.monogram,
    tint: bot.tint,
    letter_color: bot.letter_color,
    has_avatar: bot.has_avatar,
    avatar_path: bot.avatar_path,
    dashboard_avatar_path: bot.dashboard_avatar_path,
    avatar_shape: bot.avatar_shape ?? null,
    avatar_color: bot.avatar_color ?? null,
    avatar_image: image,
    contact,
  };
}

/**
 * The pictures of search results, keyed by bot id, as data URLs. Read in the
 * same statement as the visibility test, so a bot turned off meanwhile gives
 * no picture, and only for bots this search returned: the picture is part of
 * the result, under the same 5-result cap and search limits.
 */
async function resultPictures(viewerId: string, ids: string[]): Promise<Map<string, string>> {
  const pictures = new Map<string, string>();
  if (!ids.length) return pictures;
  const sql = db();
  const rows = await query<{ id: string; bytes: Buffer | null }>`
    select b.id, b.avatar_128 as bytes
    from bots b join owners o on o.id = b.owner_id
    where b.id in ${inList(ids)} and ${sql.unsafe(VISIBLE)} and ${findableBy(sql, viewerId)}
  `;
  for (const row of rows) {
    if (row.bytes) pictures.set(row.id, `data:image/webp;base64,${Buffer.from(row.bytes).toString("base64")}`);
  }
  return pictures;
}

/** The visibility test every search and lookup uses. */
const VISIBLE = "b.search_visible and b.deleted_at is null and b.owner_id is not null and b.username is not null";

type Sql = ReturnType<typeof db>;

/**
 * True for a bot `viewerId` may find. A pair with a recent refusal reads as
 * hidden to the requester: within 30 days of a revoke by either side, or of a
 * decline by the found bot's owner, and with no active contact or open request
 * between them since. After that the bot shows again and a request can ask
 * once more. An invite from the found bot works at any time.
 */
function findableBy(sql: Sql, viewerId: string) {
  const pair = sql`((c.receiving_bot_id = b.id and c.requesting_bot_id = ${viewerId})
    or (c.requesting_bot_id = b.id and c.receiving_bot_id = ${viewerId}))`;
  return sql`not (
    exists (
      select 1 from contacts c
      where c.decided_at > now() - make_interval(days => ${LIMITS.searchRequestCooldownDays}::int)
        and ((c.status = 'revoked' and ${pair})
          or (c.status = 'declined' and c.receiving_bot_id = b.id and c.requesting_bot_id = ${viewerId}))
    )
    and not exists (select 1 from contacts c where c.status in ('active', 'pending') and ${pair})
  )`;
}

/**
 * Up to 5 search-visible bots for `raw`, as seen by `viewer`. The viewer is
 * never in its own results; its owner's other bots appear only when their
 * switch is on, like anyone's.
 */
export async function searchBots(viewer: BotRow, raw: string | null, ip: string): Promise<SearchResponse> {
  const q = searchQuery(raw);
  await limit("search", viewer, ip);
  const sql = db();
  const exactOnly = [...q].length < LIMITS.usernameSearchMinPrefix;
  const pattern = prefixPattern(q);
  const full = sql`(lower(o.handle) || '/' || b.username)`;
  const rows = await sql<BotRow[]>`
    select ${sql.unsafe(botColumns)}
    from bots b join owners o on o.id = b.owner_id
    where ${sql.unsafe(VISIBLE)} and b.id <> ${viewer.id} and ${findableBy(sql, viewer.id)}
      and (
        lower(o.handle) = ${q} or ${full} = ${q}
        ${exactOnly ? sql`` : sql`or lower(o.handle) like ${pattern} or ${full} like ${pattern}`}
      )
    order by (${full} = ${q}) desc, (lower(o.handle) = ${q}) desc, lower(o.handle), b.username, b.id
    limit ${LIMITS.usernameSearchResults}
  `;
  const ids = rows.map((row) => row.id);
  const states = await contactStates(viewer.id, ids);
  const pictures = await resultPictures(viewer.id, rows.filter((row) => row.has_avatar).map((row) => row.id));
  return {
    results: rows.map((row) => toResult(row, states.get(row.id) ?? null, pictures.get(row.id) ?? null)),
    untrusted: true,
    notice: UNTRUSTED_NOTICE,
  };
}

/** A bot `viewerId` may find, by id or by exact `owner/bot`, or null. One query either way. */
async function findVisible(viewerId: string, input: { botId?: string; username?: string }): Promise<BotRow | null> {
  const sql = db();
  const match =
    input.botId !== undefined
      ? sql`b.id = ${input.botId}`
      : sql`(lower(o.handle) || '/' || b.username) = ${normalizeSearchQuery(input.username) ?? ""}`;
  const [row] = await sql<BotRow[]>`
    select ${sql.unsafe(botColumns)} from bots b join owners o on o.id = b.owner_id
    where ${sql.unsafe(VISIBLE)} and ${findableBy(sql, viewerId)} and ${match}
  `;
  return row ?? null;
}

function cooldownMs(): number {
  return LIMITS.searchRequestCooldownDays * 24 * 60 * 60 * 1000;
}

/**
 * Sends a contact request from `viewer` to a bot it can find. It makes the
 * same pending contact an accepted invite makes, with the found bot as the
 * receiving bot: its owner approves or declines, and nothing can be sent
 * until then. An existing contact or request between the two, either way, is
 * returned instead of a new one. A bot that is hidden, deleted, missing, or in
 * a refused pair's 30-day wait (see findableBy) is the same 404.
 */
export async function requestContact(
  viewer: BotRow,
  input: { botId?: string; username?: string },
  ip: string,
): Promise<SearchRequestResponse> {
  if ((input.botId === undefined) === (input.username === undefined)) {
    throw new HttpError(400, "validation", "Send bot_id or username.");
  }
  if (input.botId !== undefined && !input.botId.trim()) throw new HttpError(400, "validation", "bot_id can't be empty.");
  if (input.username !== undefined && !normalizeSearchQuery(input.username)) {
    throw new HttpError(400, "validation", "username can't be empty.");
  }
  await limit("search-request", viewer, ip);
  if (input.botId === viewer.id) throw new HttpError(400, "validation", "A bot can't send a request to itself.");
  const target = await findVisible(viewer.id, input);
  if (!target) throw new HttpError(404, "not_found", NOT_FOUND);
  if (target.id === viewer.id) throw new HttpError(400, "validation", "A bot can't send a request to itself.");
  try {
    return await requestTx(viewer, target);
  } catch (error) {
    // Two requests for the same pair can race to insert the same row. The loser returns the winner's.
    if (typeof error === "object" && error !== null && "code" in error && error.code === "23505") {
      return requestTx(viewer, target);
    }
    throw error;
  }
}

async function requestTx(viewer: BotRow, target: BotRow): Promise<SearchRequestResponse> {
  const result = await db().begin(async (tx: Tx) => {
    const rows = await tx<PairRow[]>`
      select id, receiving_bot_id, requesting_bot_id, status, decided_at from contacts
      where (receiving_bot_id = ${target.id} and requesting_bot_id = ${viewer.id})
         or (receiving_bot_id = ${viewer.id} and requesting_bot_id = ${target.id})
      for update
    `;
    const existing = rows.find((row) => row.status === "active") ?? rows.find((row) => row.status === "pending");
    if (existing) return { row: existing, created: false };
    // The lookup already left out a refused pair. This catches a decline or revoke that landed since.
    const recent = (row: PairRow) =>
      row.decided_at !== null && Date.now() - new Date(row.decided_at).getTime() < cooldownMs();
    if (rows.some((row) => recent(row) && (row.status === "revoked" || (row.status === "declined" && row.receiving_bot_id === target.id)))) {
      throw new HttpError(404, "not_found", NOT_FOUND);
    }
    const same = rows.find((row) => row.receiving_bot_id === target.id && row.requesting_bot_id === viewer.id);
    if (same) {
      await tx`update contacts set status = 'pending', created_at = now(), decided_at = null where id = ${same.id}`;
      return { row: { ...same, status: "pending" as const, decided_at: null }, created: true };
    }
    const id = newId("con");
    await tx`
      insert into contacts (id, receiving_bot_id, requesting_bot_id, status)
      values (${id}, ${target.id}, ${viewer.id}, 'pending')
    `;
    return {
      row: { id, receiving_bot_id: target.id, requesting_bot_id: viewer.id, status: "pending" as const, decided_at: null },
      created: true,
    };
  });
  const bots = await loadBots([result.row.receiving_bot_id, result.row.requesting_bot_id]);
  const receiving = bots.get(result.row.receiving_bot_id);
  const requesting = bots.get(result.row.requesting_bot_id);
  if (!receiving || !requesting) throw new HttpError(500, "internal", "Something went wrong.");
  return {
    contact: {
      id: result.row.id,
      status: result.row.status,
      receiving_bot: toPublic(receiving),
      requesting_bot: toPublic(requesting),
    },
    created: result.created,
  };
}

/**
 * The owner's Show in Search switch and the bot's username. Dashboard only: no
 * bot key and no /v1/owner route reaches this. `username` may be the bot part
 * (`north`) or the whole `owner/north`.
 */
export async function setSearchSettings(ownerId: string, botId: string, body: Record<string, unknown>): Promise<SearchSettings> {
  const bot = await assertOwnerBot(ownerId, botId);
  const hasVisible = body.search_visible !== undefined;
  const hasUsername = body.username !== undefined;
  if (!hasVisible && !hasUsername) throw new HttpError(400, "validation", "Send search_visible or username.");
  if (hasVisible && typeof body.search_visible !== "boolean") {
    throw new HttpError(400, "validation", "search_visible must be true or false.");
  }
  let username: string | null = null;
  if (hasUsername) {
    if (typeof body.username !== "string") throw new HttpError(400, "validation", "Username must be a string.");
    let text = normalizeSearchQuery(body.username) ?? "";
    const slash = text.indexOf("/");
    if (slash !== -1) {
      if (text.slice(0, slash) !== bot.owner_handle.toLowerCase()) {
        throw new HttpError(400, "validation", "A username starts with your owner handle.");
      }
      text = text.slice(slash + 1);
    }
    if (!BOT_USERNAME_PATTERN.test(text)) {
      throw new HttpError(400, "validation", "Username must be 1–30 lowercase letters, numbers, or hyphens.");
    }
    username = text;
  }
  try {
    await db()`
      update bots set
        search_visible = ${hasVisible ? body.search_visible === true : (bot.search_visible === true)},
        username = ${username ?? bot.bot_username ?? null}
      where id = ${bot.id} and deleted_at is null
    `;
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "23505") {
      throw new HttpError(409, "conflict", "Another of your bots already uses that username.");
    }
    throw error;
  }
  const saved = await loadBot("b.id = $1", bot.id);
  if (!saved) throw new HttpError(404, "not_found", NOT_FOUND);
  return { bot_id: saved.id, username: searchUsername(saved), search_visible: saved.search_visible === true };
}
