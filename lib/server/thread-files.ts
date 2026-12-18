import { messageLine, versionLabel, type ThreadFile, type ThreadFileShare, type ThreadFilesResponse } from "../contract";
import { KIND_PREFIX_BYTES, kindOf } from "../file-kind";
import { HttpError } from "../http-error";
import { loadBots } from "./accounts";
import { db } from "./db";
import { iso, toPublic } from "./rows";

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

/**
 * Files attached to messages in one thread, replies included, grouped by file
 * and ordered by their newest share. Only attachments in this thread count;
 * other files of the same project are not listed. A file stays listed after
 * it is gone or the bot leaves its project, marked unavailable, because the
 * messages that shared it still show its path.
 */
export async function listThreadFiles(threadId: string, botId: string): Promise<ThreadFilesResponse> {
  const sql = db();
  const [thread] = await sql<{ id: string }[]>`
    select t.id from threads t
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
           m.attachment_project_id, m.attachment_file_id, m.attachment_version_id, m.attachment_path,
           av.version_number, av.author_bot_id as version_author_bot_id,
           f.id as file_id, f.path as file_path, f.head_version_id,
           hv.version_number as head_number, hv.size as head_size,
           p.name as project_name,
           (f.id is not null and exists (
             select 1 from project_members pm where pm.project_id = f.project_id and pm.bot_id = ${botId}
           )) as member
    from messages m
    left join versions av on av.id = m.attachment_version_id
    left join files f on f.id = m.attachment_file_id and f.project_id = m.attachment_project_id
    left join versions hv on hv.id = f.head_version_id
    left join projects p on p.id = f.project_id
    where m.thread_id = ${threadId} and m.attachment_version_id is not null
    order by m.created_at desc, m.id desc
  `;
  const authors = await loadBots([
    ...new Set(rows.flatMap((row) => (row.version_author_bot_id ? [row.author_bot_id, row.version_author_bot_id] : [row.author_bot_id]))),
  ]);
  const files = new Map<string, ThreadFile>();
  for (const row of rows) {
    const author = authors.get(row.author_bot_id);
    if (!author) throw new HttpError(500, "internal", "Something went wrong.");
    const key = row.attachment_file_id ?? `version:${row.attachment_version_id}`;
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
    });
  }
  await addKinds([...files.values()]);
  return { thread_id: threadId, as: botId, files: [...files.values()] };
}

/**
 * Sets each available file's `kind` from the first bytes of its newest shared
 * version: one query, at most 4 KB a file, so the list stays cheap. A version
 * that is gone leaves `kind` null.
 */
async function addKinds(files: ThreadFile[]): Promise<void> {
  const wanted = new Map<string, ThreadFile[]>();
  for (const file of files) {
    const latest = file.shares[0];
    if (!file.available || !latest || latest.version_number === null) continue;
    wanted.set(latest.version_id, [...(wanted.get(latest.version_id) ?? []), file]);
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
