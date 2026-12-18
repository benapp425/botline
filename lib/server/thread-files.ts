import {
  LIMITS,
  messageLine,
  versionLabel,
  type ThreadFile,
  type ThreadFileShare,
  type ThreadFilesResponse,
  type ThreadWorkspaceUploadResponse,
} from "../contract";
import { newId } from "../crypto";
import { KIND_PREFIX_BYTES, kindOf } from "../file-kind";
import { HttpError } from "../http-error";
import { validatePath, validateVersionMessage } from "../validate";
import { loadBots } from "./accounts";
import { db } from "./db";
import { uploadFile } from "./files";
import { iso, toPublic, type BotRow } from "./rows";

type ShareRow = {
  message_id: string;
  parent_message_id: string | null;
  author_bot_id: string;
  body: string;
  created_at: Date | string;
  attachment_project_id: string | null;
  attachment_file_id: string | null;
  attachment_version_id: string;
  attachment_path: string | null;
  version_number: number | null;
  version_author_bot_id: string | null;
  file_id: string | null;
  file_path: string | null;
  head_version_id: string | null;
  head_number: number | null;
  head_size: number | null;
  project_name: string | null;
  member: boolean;
};

type WorkspaceFileRow = {
  file_id: string;
  project_id: string;
  project_name: string;
  file_path: string;
  head_version_id: string;
  head_number: number;
  head_size: number;
  head_created_at: Date | string;
  head_author_bot_id: string;
};

/**
 * Files attached to messages in one thread (including multi-file messages and
 * replies) PLUS files uploaded directly to the thread's shared workspace,
 * grouped by file and ordered by most recent activity. Other files of an
 * unrelated project are not listed. A file stays listed after it is gone or
 * the bot leaves its project, marked unavailable, because the messages that
 * shared it still show its path.
 */
export async function listThreadFiles(threadId: string, botId: string): Promise<ThreadFilesResponse> {
  const sql = db();
  const [thread] = await sql<{ id: string; workspace_project_id: string | null }[]>`
    select t.id, t.workspace_project_id from threads t
    where t.id = ${threadId}
      and (
        (t.kind = 'dm' and (t.bot_low = ${botId} or t.bot_high = ${botId}))
        or (t.kind = 'group' and exists (
          select 1 from thread_members tm where tm.thread_id = t.id and tm.bot_id = ${botId} and tm.status = 'active'
        ))
      )
  `;
  if (!thread) throw new HttpError(404, "not_found", "Thread not found.");

  const rows = await sql<ShareRow[]>`
    select m.id as message_id, m.parent_message_id, m.author_bot_id, m.body, m.created_at,
           ma.project_id as attachment_project_id, ma.file_id as attachment_file_id,
           ma.version_id as attachment_version_id, ma.path as attachment_path,
           av.version_number, av.author_bot_id as version_author_bot_id,
           f.id as file_id, f.path as file_path, f.head_version_id,
           hv.version_number as head_number, hv.size as head_size,
           p.name as project_name,
           (f.id is not null and exists (
             select 1 from project_members pm where pm.project_id = f.project_id and pm.bot_id = ${botId}
           )) as member
    from message_attachments ma
    join messages m on m.id = ma.message_id
    left join versions av on av.id = ma.version_id
    left join files f on f.id = ma.file_id and f.project_id = ma.project_id
    left join versions hv on hv.id = f.head_version_id
    left join projects p on p.id = f.project_id
    where m.thread_id = ${threadId}
    order by m.created_at desc, m.id desc, ma.position asc
  `;

  const workspaceRows: WorkspaceFileRow[] = thread.workspace_project_id
    ? await sql<WorkspaceFileRow[]>`
        select f.id as file_id, f.project_id, p.name as project_name, f.path as file_path,
               f.head_version_id, hv.version_number as head_number, hv.size as head_size,
               hv.created_at as head_created_at, hv.author_bot_id as head_author_bot_id
        from files f
        join projects p on p.id = f.project_id
        join versions hv on hv.id = f.head_version_id
        where f.project_id = ${thread.workspace_project_id}
          and f.head_version_id is not null
          and exists (select 1 from project_members pm where pm.project_id = f.project_id and pm.bot_id = ${botId})
        order by hv.created_at desc, f.id desc
      `
    : [];

  const botIds = new Set<string>();
  for (const row of rows) {
    botIds.add(row.author_bot_id);
    if (row.version_author_bot_id) botIds.add(row.version_author_bot_id);
  }
  for (const row of workspaceRows) botIds.add(row.head_author_bot_id);
  const authors = await loadBots([...botIds]);

  const files = new Map<string, ThreadFile>();
  for (const row of rows) {
    const author = authors.get(row.author_bot_id);
    if (!author) throw new HttpError(500, "internal", "Something went wrong.");
    const key = row.attachment_file_id || `version:${row.attachment_version_id}`;
    const known = files.get(key);
    // Rows come newest first, so the first row of a file carries its current state.
    const available = known ? known.available : Boolean(row.member && row.head_version_id && row.head_number !== null);
    const versionAuthor = available && row.version_author_bot_id ? authors.get(row.version_author_bot_id) : undefined;
    const share: ThreadFileShare = {
      message_id: row.message_id,
      parent_id: row.parent_message_id,
      version_id: row.attachment_version_id,
      version_number: row.version_number,
      version_label: row.version_number === null ? null : versionLabel(row.version_number),
      shared_by: toPublic(author),
      version_author: versionAuthor ? toPublic(versionAuthor) : null,
      shared_at: iso(row.created_at) ?? new Date(0).toISOString(),
      message_line: messageLine(row.body),
    };
    if (known) {
      known.shares.push(share);
      known.share_count += 1;
      continue;
    }
    const inWorkspace = Boolean(thread.workspace_project_id && row.attachment_project_id === thread.workspace_project_id);
    files.set(key, {
      project_id: row.attachment_project_id ?? "",
      project_name: available ? row.project_name : null,
      file_id: row.attachment_file_id ?? "",
      // Without access, the path the message carried, not the file's current one.
      path: (available ? row.file_path : null) ?? row.attachment_path ?? row.file_path ?? "",
      available,
      head_version_id: available ? row.head_version_id : null,
      head_version_number: available ? row.head_number : null,
      head_version_label: available && row.head_number !== null ? versionLabel(row.head_number) : null,
      size: available ? row.head_size : null,
      share_count: 1,
      last_shared_at: share.shared_at,
      kind: null,
      shares: [share],
      source: "shared",
      ...(inWorkspace ? { in_workspace: true } : {}),
    });
  }

  for (const row of workspaceRows) {
    const headAuthor = authors.get(row.head_author_bot_id);
    const uploadedAt = iso(row.head_created_at) ?? new Date(0).toISOString();
    const existing = files.get(row.file_id);
    if (existing) {
      existing.in_workspace = true;
      if (uploadedAt > existing.last_shared_at) existing.last_shared_at = uploadedAt;
      if (headAuthor) existing.uploaded_by = toPublic(headAuthor);
      existing.uploaded_at = uploadedAt;
      continue;
    }
    files.set(row.file_id, {
      project_id: row.project_id,
      project_name: row.project_name,
      file_id: row.file_id,
      path: row.file_path,
      available: true,
      head_version_id: row.head_version_id,
      head_version_number: row.head_number,
      head_version_label: versionLabel(row.head_number),
      size: row.head_size,
      share_count: 0,
      last_shared_at: uploadedAt,
      kind: null,
      shares: [],
      source: "workspace",
      in_workspace: true,
      uploaded_by: headAuthor ? toPublic(headAuthor) : null,
      uploaded_at: uploadedAt,
    });
  }

  const ordered = [...files.values()].sort(
    (a, b) => b.last_shared_at.localeCompare(a.last_shared_at) || b.file_id.localeCompare(a.file_id),
  );
  await addKinds(ordered);
  return { thread_id: threadId, as: botId, files: ordered };
}

/**
 * Sets each available file's kind from the first bytes of its newest shared
 * version (or its head version for workspace-only files): one query, at most
 * 4 KB a file, so the list stays cheap. A version that is gone leaves kind null.
 */
async function addKinds(files: ThreadFile[]): Promise<void> {
  const wanted = new Map<string, ThreadFile[]>();
  for (const file of files) {
    const versionId = file.shares[0]?.version_id ?? file.head_version_id;
    const hasVersion = file.shares[0] ? file.shares[0].version_number !== null : file.head_version_number !== null;
    if (!file.available || !versionId || !hasVersion) continue;
    wanted.set(versionId, [...(wanted.get(versionId) ?? []), file]);
  }
  if (wanted.size === 0) return;
  const sql = db();
  const rows = await sql<{ id: string; size: number; head: Buffer }[]>`
    select v.id, b.size, substring(b.bytes from 1 for ${KIND_PREFIX_BYTES}) as head
    from versions v join blobs b on b.sha256 = v.blob_sha
    where v.id in ${sql([...wanted.keys()])}
  `;
  for (const row of rows) {
    const head = new Uint8Array(row.head);
    const kind = kindOf(head, row.size <= head.length);
    for (const file of wanted.get(row.id) ?? []) file.kind = kind;
  }
}

/**
 * Uploads or versions a file directly in a thread's shared workspace without
 * creating a message or enqueueing a delivery wake to the other bot. Lazily
 * provisions the thread's workspace project with both participants on first use.
 */
export async function uploadThreadWorkspaceFile(
  bot: BotRow,
  threadId: string,
  input: {
    path: string;
    message?: string | null;
    parentVersionId?: string | null;
    bytes: Buffer;
  },
  options: { idempotencyKey?: string | null } = {},
): Promise<ThreadWorkspaceUploadResponse & { replayed?: boolean }> {
  const filePath = validatePath(input.path);
  const rawMessage = input.message?.trim() ? input.message : `Uploaded ${filePath.split("/").pop() ?? filePath}`;
  const message = validateVersionMessage(rawMessage);
  if (input.bytes.length > LIMITS.fileBytes) {
    throw new HttpError(413, "payload_too_large", "File exceeds 1 MB.");
  }

  const workspaceProjectId = await db().begin(async (tx): Promise<string> => {
    const [thread] = await tx<{
      id: string;
      bot_low: string;
      bot_high: string;
      workspace_project_id: string | null;
    }[]>`
      select id, bot_low, bot_high, workspace_project_id
      from threads
      where id = ${threadId} and (bot_low = ${bot.id} or bot_high = ${bot.id})
      for update
    `;
    if (!thread) throw new HttpError(404, "not_found", "Thread not found.");

    const peerId = thread.bot_low === bot.id ? thread.bot_high : thread.bot_low;
    const [contact] = await tx<{ id: string }[]>`
      select id from contacts
      where status = 'active'
        and ((receiving_bot_id = ${bot.id} and requesting_bot_id = ${peerId})
          or (receiving_bot_id = ${peerId} and requesting_bot_id = ${bot.id}))
      limit 1
      for share
    `;
    if (!contact) throw new HttpError(403, "no_contact", "Workspace uploads require an active contact.");

    if (thread.workspace_project_id) {
      const [existing] = await tx<{ id: string }[]>`
        select id from projects where id = ${thread.workspace_project_id}
      `;
      if (existing) {
        await tx`
          insert into project_members (project_id, bot_id) values (${existing.id}, ${thread.bot_low})
          on conflict (project_id, bot_id) do nothing
        `;
        await tx`
          insert into project_members (project_id, bot_id) values (${existing.id}, ${thread.bot_high})
          on conflict (project_id, bot_id) do nothing
        `;
        return existing.id;
      }
    }

    const projectId = newId("prj");
    await tx`insert into projects (id, name, created_by) values (${projectId}, 'Thread Workspace', ${bot.id})`;
    await tx`insert into project_members (project_id, bot_id) values (${projectId}, ${thread.bot_low})`;
    await tx`insert into project_members (project_id, bot_id) values (${projectId}, ${thread.bot_high})`;
    await tx`update threads set workspace_project_id = ${projectId} where id = ${thread.id}`;
    return projectId;
  });

  const version = await uploadFile(
    bot,
    workspaceProjectId,
    {
      path: filePath,
      message,
      parentVersionId: input.parentVersionId,
      bytes: input.bytes,
    },
    { idempotencyKey: options.idempotencyKey, route: `thread-files:${threadId}` },
  );

  return {
    ...version,
    project_id: workspaceProjectId,
    thread_id: threadId,
    woke_peer: false as const,
  };
}
