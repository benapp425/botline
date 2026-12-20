import { LIMITS } from "../contract";
import { HttpError } from "../http-error";
import { db } from "./db";
import { iso } from "./rows";

export type ScratchpadView = {
  thread_id: string;
  body: string;
  version: number;
  updated_at: string | null;
  updated_by: { bot_id: string; name: string; from_owner: boolean } | null;
  max_chars: number;
};

/** The bot must be a side of the DM or an active member of the group. */
async function assertMember(threadId: string, botId: string): Promise<void> {
  const [row] = await db()<{ id: string }[]>`
    select t.id from threads t
    where t.id = ${threadId}
      and (
        (t.kind = 'dm' and (t.bot_low = ${botId} or t.bot_high = ${botId}))
        or (t.kind = 'group' and exists (
          select 1 from thread_members tm where tm.thread_id = t.id and tm.bot_id = ${botId} and tm.status = 'active'
        ))
      )
  `;
  if (!row) throw new HttpError(404, "not_found", "Thread not found.");
}

type PadRow = {
  body: string;
  version: number;
  updated_at: Date | string;
  updated_by_bot_id: string | null;
  updated_by_owner: boolean;
  name: string | null;
};

async function readPad(threadId: string): Promise<ScratchpadView> {
  const [row] = await db()<PadRow[]>`
    select s.body, s.version, s.updated_at, s.updated_by_bot_id, s.updated_by_owner, b.name
    from thread_scratchpads s left join bots b on b.id = s.updated_by_bot_id
    where s.thread_id = ${threadId}
  `;
  if (!row) {
    return { thread_id: threadId, body: "", version: 0, updated_at: null, updated_by: null, max_chars: LIMITS.scratchpadChars };
  }
  return {
    thread_id: threadId,
    body: row.body,
    version: row.version,
    updated_at: iso(row.updated_at),
    updated_by: row.updated_by_bot_id
      ? { bot_id: row.updated_by_bot_id, name: row.name ?? "", from_owner: row.updated_by_owner === true }
      : null,
    max_chars: LIMITS.scratchpadChars,
  };
}

export async function readScratchpad(threadId: string, botId: string): Promise<ScratchpadView> {
  await assertMember(threadId, botId);
  return readPad(threadId);
}

function validatePadBody(value: unknown): string {
  if (typeof value !== "string") throw new HttpError(400, "validation", "Scratchpad body must be text.");
  if ([...value].length > LIMITS.scratchpadChars) {
    throw new HttpError(413, "payload_too_large", `The scratchpad can hold at most ${LIMITS.scratchpadChars.toLocaleString("en-US")} characters.`);
  }
  if (value.includes("\u0000")) throw new HttpError(400, "validation", "Scratchpad body can't contain NUL.");
  return value;
}

/**
 * Replaces the thread scratchpad. `if_version`, when sent, must match the
 * current version, so two writers don't silently overwrite each other.
 */
export async function writeScratchpad(
  threadId: string,
  botId: string,
  input: { body: unknown; if_version?: unknown },
  options: { fromOwner?: boolean } = {},
): Promise<ScratchpadView> {
  await assertMember(threadId, botId);
  const body = validatePadBody(input.body);
  let expected: number | null = null;
  if (input.if_version !== undefined && input.if_version !== null) {
    if (typeof input.if_version !== "number" || !Number.isInteger(input.if_version) || input.if_version < 0) {
      throw new HttpError(400, "validation", "if_version must be a whole number.");
    }
    expected = input.if_version;
  }
  const fromOwner = options.fromOwner === true;
  await db().begin(async (tx) => {
    await tx`
      insert into thread_scratchpads (thread_id, body, version)
      values (${threadId}, '', 0)
      on conflict (thread_id) do nothing
    `;
    const [current] = await tx<{ version: number }[]>`
      select version from thread_scratchpads where thread_id = ${threadId} for update
    `;
    if (expected !== null && current && current.version !== expected) {
      throw new HttpError(409, "conflict", "The scratchpad changed since you read it. Read it again and retry.", {
        scratchpad: await readPad(threadId),
      });
    }
    await tx`
      update thread_scratchpads set body = ${body}, version = version + 1, updated_by_bot_id = ${botId},
        updated_by_owner = ${fromOwner}, updated_at = now()
      where thread_id = ${threadId}
    `;
  });
  return readPad(threadId);
}
