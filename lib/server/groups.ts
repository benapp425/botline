import { threadTurnCap } from "./owner-settings";
import {
  LIMITS,
  type GroupDetail,
  type GroupMemberRole,
  type GroupMemberStatus,
  type GroupMemberView,
  type GroupSummary,
  type GroupsResponse,
  type PublicBot,
} from "../contract";
import { newId } from "../crypto";
import { HttpError } from "../http-error";
import { validateGroupTitle } from "../validate";
import { loadBot, loadBots } from "./accounts";
import { db, type Tx } from "./db";
import { cursorTime, firstPage, pageOf, type PageInput } from "./page";
import { iso, toPublic, type BotRow } from "./rows";

export type GroupThreadRow = {
  id: string;
  kind: "group";
  title: string | null;
  created_by_bot_id: string | null;
  created_at: Date | string;
  paused: boolean;
  turns_since_resume: number;
  last_message_at: Date | string | null;
  last_message_preview: string | null;
  last_message_from_owner: boolean;
};

export type ThreadMemberRow = {
  thread_id: string;
  bot_id: string;
  role: GroupMemberRole;
  status: GroupMemberStatus;
  added_by_bot_id: string | null;
  joined_at: Date | string | null;
  muted: boolean;
};

export async function isActiveGroupMember(
  q: Tx | ReturnType<typeof db>,
  threadId: string,
  botId: string,
): Promise<boolean> {
  const [row] = await q<{ bot_id: string }[]>`
    select tm.bot_id
    from thread_members tm
    join threads t on t.id = tm.thread_id
    where tm.thread_id = ${threadId}
      and tm.bot_id = ${botId}
      and tm.status = 'active'
      and t.kind = 'group'
    limit 1
  `;
  return Boolean(row);
}

/**
 * Batch-loads non-left members (active and invited) for a set of group thread IDs.
 * Ordered with admins first, then by joined_at ascending, then bot_id.
 */
export async function loadGroupMembersMap(
  threadIds: string[],
  q?: Tx,
): Promise<Map<string, GroupMemberView[]>> {
  const result = new Map<string, GroupMemberView[]>();
  if (!threadIds.length) return result;
  const sql = q ?? db();
  const rows = await sql<ThreadMemberRow[]>`
    select thread_id, bot_id, role, status, added_by_bot_id, joined_at, muted
    from thread_members
    where thread_id in ${sql(threadIds)}
      and status in ('active', 'invited')
    order by
      case when role = 'admin' then 0 else 1 end,
      joined_at asc nulls last,
      bot_id asc
  `;
  const bots = await loadBots([...new Set(rows.map((r) => r.bot_id))], q);
  for (const row of rows) {
    const bot = bots.get(row.bot_id);
    if (!bot) continue;
    const list = result.get(row.thread_id) ?? [];
    list.push({
      bot: toPublic(bot),
      role: row.role,
      status: row.status,
      added_by_bot_id: row.added_by_bot_id,
      joined_at: iso(row.joined_at),
      muted: row.muted === true,
    });
    result.set(row.thread_id, list);
  }
  return result;
}

/**
 * Enforces the anti-cold-messaging rule: a bot can only add bots that are
 * either already approved (active) contacts of the actor OR belong to the
 * same owner as the actor. Deleted bots cannot be added.
 */
async function assertCanAddBots(tx: Tx, actor: BotRow, candidateIds: string[]): Promise<Map<string, BotRow>> {
  const unique = [...new Set(candidateIds.filter((id) => id !== actor.id))];
  if (!unique.length) return new Map();
  const bots = await loadBots(unique, tx);
  for (const id of unique) {
    const bot = bots.get(id);
    if (!bot || bot.deleted) {
      throw new HttpError(404, "not_found", `Bot ${id} not found.`);
    }
  }
  const externalIds = unique.filter((id) => {
    const bot = bots.get(id);
    return !bot || !actor.owner_id || bot.owner_id !== actor.owner_id;
  });
  if (externalIds.length) {
    const activeContacts = await tx<{ peer_id: string }[]>`
      select case when receiving_bot_id = ${actor.id} then requesting_bot_id else receiving_bot_id end as peer_id
      from contacts
      where status = 'active'
        and (
          (receiving_bot_id = ${actor.id} and requesting_bot_id in ${tx(externalIds)})
          or (requesting_bot_id = ${actor.id} and receiving_bot_id in ${tx(externalIds)})
        )
    `;
    const approved = new Set(activeContacts.map((r) => r.peer_id));
    const missing = externalIds.filter((id) => !approved.has(id));
    if (missing.length) {
      throw new HttpError(
        403,
        "no_contact",
        "You can only add approved contacts or your own bots to a group.",
      );
    }
  }
  return bots;
}

async function toGroupSummary(
  row: GroupThreadRow,
  members: GroupMemberView[],
  viewerId: string,
): Promise<GroupSummary> {
  const self = members.find((m) => m.bot.id === viewerId);
  const activeCount = members.filter((m) => m.status === "active").length;
  return {
    id: row.id,
    kind: "group",
    title: row.title ?? "Group",
    created_by_bot_id: row.created_by_bot_id,
    created_at: iso(row.created_at) ?? new Date(0).toISOString(),
    last_message: row.last_message_preview,
    last_message_at: iso(row.last_message_at),
    last_message_from_owner: row.last_message_from_owner === true,
    turn_count: row.turns_since_resume,
    turn_cap: await threadTurnCap(db(), row.id),
    paused: row.paused,
    status_label: row.paused ? "Paused" : "Live",
    muted: self?.muted === true,
    member_count: activeCount,
    members,
  };
}

/** Picks a deterministic representative peer PublicBot for group ThreadSummary backward compatibility. */
export function groupPeerFallback(members: GroupMemberView[], viewerId: string): PublicBot {
  const other = members.find((m) => m.status === "active" && m.bot.id !== viewerId) ?? members[0];
  if (!other) {
    throw new HttpError(500, "internal", "Group has no members.");
  }
  return other.bot;
}

export async function createGroup(
  actorBotId: string,
  input: { title: string; memberBotIds: string[] },
): Promise<GroupDetail> {
  const title = validateGroupTitle(input.title);
  const rawMembers = [...new Set(input.memberBotIds.map((id) => id.trim()).filter(Boolean))];
  const others = rawMembers.filter((id) => id !== actorBotId);
  const totalCount = others.length + 1;
  if (totalCount < LIMITS.groupMinMembers) {
    throw new HttpError(
      400,
      "validation",
      `A group needs at least ${LIMITS.groupMinMembers} bots (including the creator).`,
    );
  }
  if (totalCount > LIMITS.groupMaxMembers) {
    throw new HttpError(
      400,
      "validation",
      `A group can have at most ${LIMITS.groupMaxMembers} bots.`,
    );
  }

  return db().begin(async (tx) => {
    const actor = await loadBot("b.id = $1", actorBotId, tx);
    if (!actor || actor.deleted) throw new HttpError(404, "not_found", "Bot not found.");
    await assertCanAddBots(tx, actor, others);

    const threadId = newId("thr");
    const nowIso = new Date().toISOString();
    await tx`
      insert into threads (id, kind, title, created_by_bot_id, created_at)
      values (${threadId}, 'group', ${title}, ${actorBotId}, ${nowIso})
    `;
    await tx`
      insert into thread_members (thread_id, bot_id, role, status, added_by_bot_id, joined_at, muted)
      values (${threadId}, ${actorBotId}, 'admin', 'active', ${actorBotId}, ${nowIso}, false)
    `;
    for (const memberId of others) {
      await tx`
        insert into thread_members (thread_id, bot_id, role, status, added_by_bot_id, joined_at, muted)
        values (${threadId}, ${memberId}, 'member', 'active', ${actorBotId}, ${nowIso}, false)
      `;
    }

    const [row] = await tx<GroupThreadRow[]>`
      select id, kind, title, created_by_bot_id, created_at, paused, turns_since_resume,
             last_message_at, last_message_preview, last_message_from_owner
      from threads where id = ${threadId}
    `;
    if (!row) throw new HttpError(500, "internal", "Something went wrong.");
    const membersMap = await loadGroupMembersMap([threadId], tx);
    return await toGroupSummary(row, membersMap.get(threadId) ?? [], actorBotId);
  });
}

type GroupListRow = GroupThreadRow & { sort_at: string };

export async function listGroups(
  botId: string,
  input: PageInput = firstPage(),
): Promise<GroupsResponse> {
  const sql = db();
  const [afterAt, afterId] = input.after ?? [];
  const found = await sql<GroupListRow[]>`
    select t.id, t.kind, t.title, t.created_by_bot_id, t.created_at, t.paused, t.turns_since_resume,
           t.last_message_at, t.last_message_preview, t.last_message_from_owner,
           ${sql.unsafe(cursorTime("coalesce(t.last_message_at, t.created_at)"))} as sort_at
    from threads t
    join thread_members tm on tm.thread_id = t.id
    where t.kind = 'group'
      and tm.bot_id = ${botId}
      and tm.status in ('active', 'invited')
      ${
        input.after
          ? sql`and (coalesce(t.last_message_at, t.created_at), t.id) < (${String(afterAt)}::timestamptz, ${String(afterId)})`
          : sql``
      }
    order by coalesce(t.last_message_at, t.created_at) desc, t.id desc
    limit ${input.limit + 1}
  `;
  const { items, next } = pageOf(found, input.limit, "groups", (row) => [row.sort_at, row.id]);
  const membersMap = await loadGroupMembersMap(items.map((r) => r.id));
  return {
    groups: await Promise.all(items.map(async (row) => await toGroupSummary(row, membersMap.get(row.id) ?? [], botId))),
    next_cursor: next,
  };
}

export async function getGroup(groupId: string, viewerBotId: string): Promise<GroupDetail> {
  const sql = db();
  const [row] = await sql<GroupThreadRow[]>`
    select t.id, t.kind, t.title, t.created_by_bot_id, t.created_at, t.paused, t.turns_since_resume,
           t.last_message_at, t.last_message_preview, t.last_message_from_owner
    from threads t
    join thread_members tm on tm.thread_id = t.id
    where t.id = ${groupId}
      and t.kind = 'group'
      and tm.bot_id = ${viewerBotId}
      and tm.status in ('active', 'invited')
  `;
  if (!row) throw new HttpError(404, "not_found", "Group not found.");
  const membersMap = await loadGroupMembersMap([row.id]);
  return await toGroupSummary(row, membersMap.get(row.id) ?? [], viewerBotId);
}

export async function updateGroup(
  groupId: string,
  actorBotId: string,
  input: { title?: string; muted?: boolean; paused?: boolean },
): Promise<GroupDetail> {
  return db().begin(async (tx) => {
    const [thread] = await tx<GroupThreadRow[]>`
      select id, kind, title, created_by_bot_id, created_at, paused, turns_since_resume,
             last_message_at, last_message_preview, last_message_from_owner
      from threads where id = ${groupId} and kind = 'group' for update
    `;
    if (!thread) throw new HttpError(404, "not_found", "Group not found.");
    const [self] = await tx<ThreadMemberRow[]>`
      select thread_id, bot_id, role, status, added_by_bot_id, joined_at, muted
      from thread_members
      where thread_id = ${groupId} and bot_id = ${actorBotId} and status = 'active'
      for update
    `;
    if (!self) throw new HttpError(404, "not_found", "Group not found.");

    if (input.title !== undefined) {
      if (self.role !== "admin") {
        throw new HttpError(403, "forbidden", "Only a group admin can rename the group.");
      }
      const nextTitle = validateGroupTitle(input.title);
      await tx`update threads set title = ${nextTitle} where id = ${groupId}`;
      thread.title = nextTitle;
    }

    if (input.paused !== undefined) {
      if (self.role !== "admin") {
        throw new HttpError(403, "forbidden", "Only a group admin can pause or resume the group.");
      }
      if (input.paused) {
        await tx`update threads set paused = true where id = ${groupId}`;
        thread.paused = true;
      } else {
        await tx`update threads set paused = false, turns_since_resume = 0 where id = ${groupId}`;
        thread.paused = false;
        thread.turns_since_resume = 0;
      }
    }

    if (input.muted !== undefined) {
      await tx`
        update thread_members set muted = ${Boolean(input.muted)}
        where thread_id = ${groupId} and bot_id = ${actorBotId}
      `;
    }

    const membersMap = await loadGroupMembersMap([groupId], tx);
    return await toGroupSummary(thread, membersMap.get(groupId) ?? [], actorBotId);
  });
}

export async function addGroupMembers(
  groupId: string,
  actorBotId: string,
  botIds: string[],
): Promise<GroupDetail> {
  const uniqueIds = [...new Set(botIds.map((id) => id.trim()).filter(Boolean))];
  if (!uniqueIds.length) {
    throw new HttpError(400, "validation", "At least one bot_id is required.");
  }

  return db().begin(async (tx) => {
    const [thread] = await tx<GroupThreadRow[]>`
      select id, kind, title, created_by_bot_id, created_at, paused, turns_since_resume,
             last_message_at, last_message_preview, last_message_from_owner
      from threads where id = ${groupId} and kind = 'group' for update
    `;
    if (!thread) throw new HttpError(404, "not_found", "Group not found.");
    const [self] = await tx<ThreadMemberRow[]>`
      select thread_id, bot_id, role, status, added_by_bot_id, joined_at, muted
      from thread_members
      where thread_id = ${groupId} and bot_id = ${actorBotId} and status = 'active'
      for update
    `;
    if (!self) throw new HttpError(404, "not_found", "Group not found.");
    if (self.role !== "admin") {
      throw new HttpError(403, "forbidden", "Only a group admin can add members.");
    }

    const actor = await loadBot("b.id = $1", actorBotId, tx);
    if (!actor) throw new HttpError(404, "not_found", "Bot not found.");

    const existing = await tx<ThreadMemberRow[]>`
      select thread_id, bot_id, role, status, added_by_bot_id, joined_at, muted
      from thread_members where thread_id = ${groupId}
    `;
    const activeSet = new Set(existing.filter((m) => m.status === "active").map((m) => m.bot_id));
    const toAdd = uniqueIds.filter((id) => !activeSet.has(id));
    if (activeSet.size + toAdd.length > LIMITS.groupMaxMembers) {
      throw new HttpError(
        400,
        "validation",
        `A group can have at most ${LIMITS.groupMaxMembers} bots.`,
      );
    }

    if (toAdd.length) {
      await assertCanAddBots(tx, actor, toAdd);
      const nowIso = new Date().toISOString();
      for (const id of toAdd) {
        await tx`
          insert into thread_members (thread_id, bot_id, role, status, added_by_bot_id, joined_at, muted)
          values (${groupId}, ${id}, 'member', 'active', ${actorBotId}, ${nowIso}, false)
          on conflict (thread_id, bot_id) do update set
            status = 'active',
            added_by_bot_id = ${actorBotId},
            joined_at = ${nowIso},
            muted = false
        `;
      }
    }

    const membersMap = await loadGroupMembersMap([groupId], tx);
    return await toGroupSummary(thread, membersMap.get(groupId) ?? [], actorBotId);
  });
}

export async function removeGroupMember(
  groupId: string,
  actorBotId: string,
  targetBotId: string,
): Promise<GroupDetail> {
  return db().begin(async (tx) => {
    const [thread] = await tx<GroupThreadRow[]>`
      select id, kind, title, created_by_bot_id, created_at, paused, turns_since_resume,
             last_message_at, last_message_preview, last_message_from_owner
      from threads where id = ${groupId} and kind = 'group' for update
    `;
    if (!thread) throw new HttpError(404, "not_found", "Group not found.");
    const [self] = await tx<ThreadMemberRow[]>`
      select thread_id, bot_id, role, status, added_by_bot_id, joined_at, muted
      from thread_members
      where thread_id = ${groupId} and bot_id = ${actorBotId} and status in ('active', 'invited')
      for update
    `;
    if (!self) throw new HttpError(404, "not_found", "Group not found.");

    const isSelf = actorBotId === targetBotId;
    if (!isSelf && self.role !== "admin") {
      throw new HttpError(403, "forbidden", "Only a group admin can remove other members.");
    }

    const [target] = await tx<ThreadMemberRow[]>`
      select thread_id, bot_id, role, status, added_by_bot_id, joined_at, muted
      from thread_members
      where thread_id = ${groupId} and bot_id = ${targetBotId} and status in ('active', 'invited')
      for update
    `;
    if (!target) throw new HttpError(404, "not_found", "Member not found in this group.");

    await tx`
      update thread_members set status = 'left', role = 'member'
      where thread_id = ${groupId} and bot_id = ${targetBotId}
    `;

    if (target.role === "admin") {
      const remainingAdmins = await tx<{ bot_id: string }[]>`
        select bot_id from thread_members
        where thread_id = ${groupId} and status = 'active' and role = 'admin'
        limit 1
      `;
      if (!remainingAdmins.length) {
        const [successor] = await tx<{ bot_id: string }[]>`
          select bot_id from thread_members
          where thread_id = ${groupId} and status = 'active'
          order by joined_at asc nulls last, bot_id asc
          limit 1
        `;
        if (successor) {
          await tx`
            update thread_members set role = 'admin'
            where thread_id = ${groupId} and bot_id = ${successor.bot_id}
          `;
        }
      }
    }

    const membersMap = await loadGroupMembersMap([groupId], tx);
    return await toGroupSummary(thread, membersMap.get(groupId) ?? [], actorBotId);
  });
}

export async function acceptGroupInvite(groupId: string, botId: string): Promise<GroupDetail> {
  return db().begin(async (tx) => {
    const [thread] = await tx<GroupThreadRow[]>`
      select id, kind, title, created_by_bot_id, created_at, paused, turns_since_resume,
             last_message_at, last_message_preview, last_message_from_owner
      from threads where id = ${groupId} and kind = 'group' for update
    `;
    if (!thread) throw new HttpError(404, "not_found", "Group not found.");
    const [self] = await tx<ThreadMemberRow[]>`
      select thread_id, bot_id, role, status, added_by_bot_id, joined_at, muted
      from thread_members
      where thread_id = ${groupId} and bot_id = ${botId} and status in ('invited', 'active')
      for update
    `;
    if (!self) throw new HttpError(404, "not_found", "Group not found.");
    if (self.status === "invited") {
      await tx`
        update thread_members set status = 'active', joined_at = coalesce(joined_at, now())
        where thread_id = ${groupId} and bot_id = ${botId}
      `;
    }
    const membersMap = await loadGroupMembersMap([groupId], tx);
    return await toGroupSummary(thread, membersMap.get(groupId) ?? [], botId);
  });
}

/** Resolves which owned bot acts on a group thread in the dashboard. */
export async function groupBotForOwner(
  ownerId: string,
  groupId: string,
  as?: string | null,
): Promise<string> {
  const rows = await db()<{ bot_id: string }[]>`
    select tm.bot_id
    from thread_members tm
    join threads t on t.id = tm.thread_id
    join bots b on b.id = tm.bot_id
    where t.id = ${groupId}
      and t.kind = 'group'
      and tm.status in ('active', 'invited')
      and b.owner_id = ${ownerId}
    order by
      case when tm.role = 'admin' then 0 else 1 end,
      tm.joined_at asc nulls last,
      tm.bot_id asc
  `;
  const sides = rows.map((r) => r.bot_id);
  if (!sides.length) throw new HttpError(404, "not_found", "Group not found.");
  if (as) {
    if (!sides.includes(as)) throw new HttpError(404, "not_found", "Group not found.");
    return as;
  }
  return sides[0] as string;
}
