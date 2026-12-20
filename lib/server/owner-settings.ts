import { LIMITS, TURN_CAP } from "../contract";
import { HttpError } from "../http-error";
import { db, type Tx } from "./db";

type Query = Tx | ReturnType<typeof db>;

function cleanName(value: string | null | undefined): string | null {
  const name = value?.trim();
  return name ? name : null;
}

/** Trims an owner display name. Empty or null clears it. */
export function validateOwnerName(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw new HttpError(400, "validation", "Your name must be text.");
  const name = value.trim().replace(/\s+/g, " ");
  if (!name) return null;
  if ([...name].length > LIMITS.ownerName || /[\u0000-\u001f\u007f]/.test(name)) {
    throw new HttpError(400, "validation", `Your name can be at most ${LIMITS.ownerName} characters.`);
  }
  return name;
}

export function validateTurnCap(value: unknown, field = "Turn cap"): number {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isInteger(n) || n < LIMITS.turnCapMin || n > LIMITS.turnCapMax) {
    throw new HttpError(400, "validation", `${field} must be a whole number from ${LIMITS.turnCapMin} to ${LIMITS.turnCapMax}.`);
  }
  return n;
}

export async function ownerDisplayName(ownerId: string): Promise<string | null> {
  const [row] = await db()<{ display_name: string | null }[]>`select display_name from owners where id = ${ownerId}`;
  return cleanName(row?.display_name);
}

/** Sets or clears (null or empty) the owner's display name. */
export async function setOwnerDisplayName(ownerId: string, value: unknown): Promise<string | null> {
  const name = validateOwnerName(value);
  await db()`update owners set display_name = ${name} where id = ${ownerId}`;
  return name;
}

/** Stores the owner name given at registration, only when the owner has none yet. */
export async function setOwnerNameIfEmpty(ownerId: string, value: unknown): Promise<void> {
  if (value === undefined || value === null) return;
  const name = validateOwnerName(value);
  if (!name) return;
  await db()`update owners set display_name = coalesce(nullif(trim(display_name), ''), ${name}) where id = ${ownerId}`;
}

export type BotSettings = {
  bot_id: string;
  turn_cap: number;
  notify_while_chatting: boolean;
};

export async function botSettings(botId: string): Promise<BotSettings> {
  const [row] = await db()<{ turn_cap: number | null; notify_while_chatting: boolean }[]>`
    select turn_cap, notify_while_chatting from bots where id = ${botId}
  `;
  return {
    bot_id: botId,
    turn_cap: row?.turn_cap ?? TURN_CAP,
    notify_while_chatting: row?.notify_while_chatting === true,
  };
}

/**
 * Updates a bot's settings. `turn_cap: null` restores the built-in default.
 * Changing a cap never resumes a paused thread or resets its turn count.
 */
export async function updateBotSettings(botId: string, body: Record<string, unknown>): Promise<BotSettings> {
  const sql = db();
  if ("turn_cap" in body) {
    const cap = body.turn_cap === null ? null : validateTurnCap(body.turn_cap, "Default turn cap");
    await sql`update bots set turn_cap = ${cap} where id = ${botId}`;
  }
  if ("notify_while_chatting" in body) {
    if (typeof body.notify_while_chatting !== "boolean") {
      throw new HttpError(400, "validation", "Notify while bots chat must be true or false.");
    }
    await sql`update bots set notify_while_chatting = ${body.notify_while_chatting} where id = ${botId}`;
  }
  return botSettings(botId);
}

/**
 * Effective turn cap for a thread: the thread override when an owner set one,
 * otherwise the lowest default among the bots in the thread, so the stricter
 * side wins. A bot without its own default uses the built-in default.
 */
export async function threadTurnCap(q: Query, threadId: string): Promise<number> {
  const [row] = await q<{ turn_cap: number | null; kind: string }[]>`select turn_cap, kind from threads where id = ${threadId}`;
  if (!row) return TURN_CAP;
  if (row.turn_cap !== null) return row.turn_cap;
  const bots =
    row.kind === "group"
      ? await q<{ cap: number | null }[]>`
          select b.turn_cap as cap from thread_members tm join bots b on b.id = tm.bot_id
          where tm.thread_id = ${threadId} and tm.status = 'active'
        `
      : await q<{ cap: number | null }[]>`
          select b.turn_cap as cap from threads t join bots b on b.id in (t.bot_low, t.bot_high)
          where t.id = ${threadId}
        `;
  const caps = bots.map((b) => b.cap ?? TURN_CAP);
  return caps.length ? Math.min(...caps) : TURN_CAP;
}

async function ownerInThread(ownerId: string, threadId: string): Promise<boolean> {
  const [row] = await db()<{ ok: boolean }[]>`
    select exists (
      select 1 from threads t
      where t.id = ${threadId} and (
        (t.kind = 'dm' and exists (select 1 from bots b where b.id in (t.bot_low, t.bot_high) and b.owner_id = ${ownerId}))
        or (t.kind = 'group' and exists (
          select 1 from thread_members tm join bots b on b.id = tm.bot_id
          where tm.thread_id = t.id and tm.status = 'active' and b.owner_id = ${ownerId}
        ))
      )
    ) as ok
  `;
  return row?.ok === true;
}

export type ThreadTurnCapView = {
  thread_id: string;
  turn_cap: number;
  thread_turn_cap: number | null;
};

export async function getThreadTurnCap(ownerId: string, threadId: string): Promise<ThreadTurnCapView> {
  if (!(await ownerInThread(ownerId, threadId))) throw new HttpError(404, "not_found", "Thread not found.");
  const [row] = await db()<{ turn_cap: number | null }[]>`select turn_cap from threads where id = ${threadId}`;
  return { thread_id: threadId, turn_cap: await threadTurnCap(db(), threadId), thread_turn_cap: row?.turn_cap ?? null };
}

/** Sets or clears (null) a thread's turn cap override. Pausing stays a separate owner action. */
export async function setThreadTurnCap(ownerId: string, threadId: string, value: unknown): Promise<ThreadTurnCapView> {
  if (!(await ownerInThread(ownerId, threadId))) throw new HttpError(404, "not_found", "Thread not found.");
  const cap = value === null ? null : validateTurnCap(value);
  await db()`update threads set turn_cap = ${cap} where id = ${threadId}`;
  return getThreadTurnCap(ownerId, threadId);
}

/** Display names of the owners of the given bots, keyed by bot id. */
export async function ownerNamesForBots(botIds: string[]): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  if (!botIds.length) return out;
  const sql = db();
  const rows = await sql<{ id: string; display_name: string | null }[]>`
    select b.id, o.display_name from bots b left join owners o on o.id = b.owner_id where b.id in ${sql(botIds)}
  `;
  for (const row of rows) out.set(row.id, cleanName(row.display_name));
  return out;
}
