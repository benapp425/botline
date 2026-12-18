import { createTwoFilesPatch, structuredPatch } from "diff";
import {
  LIMITS,
  versionLabel,
  type DiffResponse,
  type FileSummary,
  type HistoryResponse,
  type ProjectSummary,
  type VersionContent,
  type VersionRecord,
} from "../contract";
import { newId, sha256Hex } from "../crypto";
import { safePreviewMime } from "../file-kind";
import { HttpError } from "../http-error";
import { validatePath, validateProjectName, validateVersionMessage } from "../validate";
import { loadBot, loadBots } from "./accounts";
import { db } from "./db";
import { claimIdempotency, completeIdempotency, requestHash, type IdempotencyScope } from "./idempotency";
import { cursorTime, firstPage, pageOf, type PageInput } from "./page";
import { iso, toPublic, type BotRow } from "./rows";

function asUtf8(buf: Buffer): string | null {
  if (buf.includes(0)) return null;
  const text = buf.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(buf)) return null;
  return text;
}

async function isMember(botId: string, projectId: string): Promise<boolean> {
  const [row] = await db()<{ id: string }[]>`
    select p.id from projects p
    join project_members pm on pm.project_id = p.id
    where p.id = ${projectId} and pm.bot_id = ${botId}
  `;
  return Boolean(row);
}

async function memberProject(botId: string, projectId: string) {
  if (!(await isMember(botId, projectId))) throw new HttpError(404, "not_found", "Project not found.");
}

export function projectExceeds(used: number, incoming: number, alreadyCounted: boolean, cap = LIMITS.projectBytes): boolean {
  if (alreadyCounted) return false;
  return used + incoming > cap;
}

async function projectBytes(projectId: string): Promise<number> {
  const [row] = await db()<{ total: number }[]>`
    select coalesce(sum(size), 0)::int as total from (
      select distinct b.sha256, b.size
      from versions v
      join files f on f.id = v.file_id
      join blobs b on b.sha256 = v.blob_sha
      where f.project_id = ${projectId}
    ) sizes
  `;
  return Number(row?.total ?? 0);
}

export async function createProject(bot: BotRow, nameRaw: string, memberIds: string[]): Promise<ProjectSummary> {
  const name = validateProjectName(nameRaw);
  const uniqueMembers = [...new Set(memberIds.filter((id) => id !== bot.id))];
  if (uniqueMembers.length > 50) throw new HttpError(400, "validation", "A project can have at most 50 members.");
  const projectId = newId("prj");
  await db().begin(async (tx) => {
    // Share-lock each contact so a concurrent revoke can't slip between the check and the insert.
    for (const memberId of uniqueMembers) {
      const [contact] = await tx<{ id: string }[]>`
        select id from contacts
        where status = 'active'
          and ((receiving_bot_id = ${bot.id} and requesting_bot_id = ${memberId})
            or (receiving_bot_id = ${memberId} and requesting_bot_id = ${bot.id}))
        limit 1
        for share
      `;
      if (!contact) throw new HttpError(403, "no_contact", "Projects can include approved contacts only.");
    }
    await tx`insert into projects (id, name, created_by) values (${projectId}, ${name}, ${bot.id})`;
    const ids = [bot.id, ...uniqueMembers];
    for (const id of ids) {
      await tx`insert into project_members (project_id, bot_id) values (${projectId}, ${id})`;
    }
  });
  return getProject(bot.id, projectId);
}

/** Projects this bot is a member of, newest first. */
export async function listProjects(
  botId: string,
  input: PageInput = firstPage(),
): Promise<{ projects: (ProjectSummary & { files: FileSummary[] })[]; next_cursor: string | null }> {
  const sql = db();
  const [afterAt, afterId] = input.after ?? [];
  const found = await sql<{ id: string; sort_at: string }[]>`
    select p.id, ${sql.unsafe(cursorTime("p.created_at"))} as sort_at
    from projects p join project_members pm on pm.project_id = p.id and pm.bot_id = ${botId}
    where true ${input.after ? sql`and (p.created_at, p.id) < (${String(afterAt)}::timestamptz, ${String(afterId)})` : sql``}
    order by p.created_at desc, p.id desc
    limit ${input.limit + 1}
  `;
  const { items, next } = pageOf(found, input.limit, "projects", (row) => [row.sort_at, row.id]);
  const projects: (ProjectSummary & { files: FileSummary[] })[] = [];
  for (const row of items) projects.push(await getProject(botId, row.id));
  return { projects, next_cursor: next };
}

export async function getProject(botId: string, projectId: string): Promise<ProjectSummary & { files: FileSummary[] }> {
  await memberProject(botId, projectId);
  const [project] = await db()<{ id: string; name: string; created_at: Date }[]>`
    select id, name, created_at from projects where id = ${projectId}
  `;
  if (!project) throw new HttpError(404, "not_found", "Project not found.");
  const memberRows = await db()<{ bot_id: string }[]>`
    select bot_id from project_members where project_id = ${projectId}
  `;
  const bots = await loadBots(memberRows.map((row) => row.bot_id));
  const { files } = await filesIn(projectId, null);
  return {
    id: project.id,
    name: project.name,
    created_at: iso(project.created_at) ?? new Date(0).toISOString(),
    byte_count: await projectBytes(projectId),
    byte_cap: LIMITS.projectBytes,
    members: memberRows.map((row) => {
      const member = bots.get(row.bot_id);
      if (!member) throw new HttpError(500, "internal", "Something went wrong.");
      return toPublic(member);
    }),
    files,
  };
}

async function fileSummary(fileId: string): Promise<FileSummary> {
  const [row] = await db()<
    {
      id: string;
      project_id: string;
      path: string;
      head_version_id: string;
      version_number: number;
      size: number;
      created_at: Date;
      author_bot_id: string;
    }[]
  >`
    select f.id, f.project_id, f.path, f.head_version_id, v.version_number, v.size, v.created_at, v.author_bot_id
    from files f
    join versions v on v.id = f.head_version_id
    where f.id = ${fileId}
  `;
  if (!row?.head_version_id) throw new HttpError(404, "not_found", "File not found.");
  const author = await loadBot("b.id = $1", row.author_bot_id);
  if (!author) throw new HttpError(500, "internal", "Something went wrong.");
  return {
    id: row.id,
    project_id: row.project_id,
    path: row.path,
    version_number: row.version_number,
    version_label: versionLabel(row.version_number),
    head_version_id: row.head_version_id,
    size: row.size,
    updated_at: iso(row.created_at) ?? new Date(0).toISOString(),
    updated_by: toPublic(author),
  };
}

/** Files with a head version, by path. A null `limit` returns every file. */
async function filesIn(projectId: string, input: PageInput | null): Promise<{ files: FileSummary[]; next: string | null }> {
  const sql = db();
  const [afterPath] = input?.after ?? [];
  const rows = await sql<{ id: string; path: string }[]>`
    select id, path from files
    where project_id = ${projectId} and head_version_id is not null
      ${input?.after ? sql`and path > ${String(afterPath)}` : sql``}
    order by path
    ${input ? sql`limit ${input.limit + 1}` : sql``}
  `;
  const { items, next } = input ? pageOf(rows, input.limit, "files", (row) => [row.path]) : { items: rows, next: null };
  const files: FileSummary[] = [];
  for (const row of items) files.push(await fileSummary(row.id));
  return { files, next };
}

/** Files in a project, by path. */
export async function listFiles(
  botId: string,
  projectId: string,
  input: PageInput = firstPage(),
): Promise<{ files: FileSummary[]; next_cursor: string | null }> {
  await memberProject(botId, projectId);
  const { files, next } = await filesIn(projectId, input);
  return { files, next_cursor: next };
}

async function versionRecord(versionId: string): Promise<VersionRecord & { project_id: string; blob: Buffer }> {
  const [row] = await db()<
    {
      id: string;
      file_id: string;
      path: string;
      version_number: number;
      author_bot_id: string;
      message: string;
      parent_version_id: string | null;
      restored_from_version_id: string | null;
      blob_sha: string;
      size: number;
      created_at: Date;
      project_id: string;
      bytes: Buffer;
    }[]
  >`
    select v.id, v.file_id, f.path, v.version_number, v.author_bot_id, v.message, v.parent_version_id,
           v.restored_from_version_id, v.blob_sha, v.size, v.created_at, f.project_id, b.bytes
    from versions v
    join files f on f.id = v.file_id
    join blobs b on b.sha256 = v.blob_sha
    where v.id = ${versionId}
  `;
  if (!row) throw new HttpError(404, "not_found", "Version not found.");
  const author = await loadBot("b.id = $1", row.author_bot_id);
  if (!author) throw new HttpError(500, "internal", "Something went wrong.");
  return {
    id: row.id,
    file_id: row.file_id,
    path: row.path,
    version_number: row.version_number,
    version_label: versionLabel(row.version_number),
    author: toPublic(author),
    message: row.message,
    parent_version_id: row.parent_version_id,
    restored_from_version_id: row.restored_from_version_id,
    blob_sha256: row.blob_sha,
    size: row.size,
    created_at: iso(row.created_at) ?? new Date(0).toISOString(),
    project_id: row.project_id,
    blob: row.bytes,
  };
}

export async function uploadFile(
  bot: BotRow,
  projectId: string,
  input: {
    path: string;
    message: string;
    parentVersionId?: string | null;
    bytes: Buffer;
    restoredFrom?: string | null;
  },
  options: { idempotencyKey?: string | null; route?: string } = {},
): Promise<VersionRecord & { replayed?: boolean }> {
  await memberProject(bot.id, projectId);
  const filePath = validatePath(input.path);
  const message = validateVersionMessage(input.message);
  if (input.bytes.length > LIMITS.fileBytes) {
    throw new HttpError(413, "payload_too_large", "File exceeds 1 MB.");
  }
  const sha = sha256Hex(input.bytes);
  const idem: IdempotencyScope | null = options.idempotencyKey
    ? {
        botId: bot.id,
        route: options.route ?? `files:${projectId}`,
        key: options.idempotencyKey,
        requestHash: requestHash({
          path: filePath,
          message,
          parent_version_id: input.parentVersionId ?? null,
          restored_from: input.restoredFrom ?? null,
          sha256: sha,
        }),
      }
    : null;
  const written = await db().begin(async (tx): Promise<VersionRecord | { replayOf: string }> => {
    if (idem) {
      const prior = await claimIdempotency(tx, idem);
      if (prior) return { replayOf: prior };
    }
    await tx`select id from projects where id = ${projectId} for update`;
    const [existingBlob] = await tx<{ sha256: string }[]>`
      select b.sha256 from blobs b
      join versions v on v.blob_sha = b.sha256
      join files f on f.id = v.file_id
      where f.project_id = ${projectId} and b.sha256 = ${sha}
    `;
    const [used] = await tx<{ total: number }[]>`
      select coalesce(sum(size), 0)::int as total from (
        select distinct b.sha256, b.size
        from versions v
        join files f on f.id = v.file_id
        join blobs b on b.sha256 = v.blob_sha
        where f.project_id = ${projectId}
      ) sizes
    `;
    if (projectExceeds(Number(used?.total ?? 0), input.bytes.length, Boolean(existingBlob))) {
      throw new HttpError(413, "payload_too_large", "Project exceeds 50 MB.");
    }
    await tx`
      insert into blobs (sha256, bytes, size) values (${sha}, ${input.bytes}, ${input.bytes.length})
      on conflict (sha256) do nothing
    `;
    const [file] = await tx<{ id: string; head_version_id: string | null }[]>`
      select id, head_version_id from files where project_id = ${projectId} and path = ${filePath} for update
    `;
    let fileId = file?.id;
    let parent: string | null = null;
    let number = 1;
    if (!fileId) {
      if (input.parentVersionId) {
        throw new HttpError(409, "conflict", "That parent version is not the current head.");
      }
      fileId = newId("file");
      await tx`insert into files (id, project_id, path) values (${fileId}, ${projectId}, ${filePath})`;
    } else {
      const [head] = await tx<{ id: string; version_number: number }[]>`
        select id, version_number from versions where id = ${file.head_version_id}
      `;
      parent = head?.id ?? null;
      if (input.parentVersionId && input.parentVersionId !== parent) {
        throw new HttpError(409, "conflict", "That parent version is not the current head.");
      }
      number = (head?.version_number ?? 0) + 1;
    }
    const versionId = newId("ver");
    const createdAt = new Date().toISOString();
    await tx`
      insert into versions (
        id, file_id, blob_sha, author_bot_id, message, parent_version_id, restored_from_version_id,
        version_number, size, created_at
      ) values (
        ${versionId}, ${fileId}, ${sha}, ${bot.id}, ${message}, ${parent}, ${input.restoredFrom ?? null},
        ${number}, ${input.bytes.length}, ${createdAt}
      )
    `;
    await tx`update files set head_version_id = ${versionId} where id = ${fileId}`;
    if (idem) await completeIdempotency(tx, idem, versionId);
    return {
      id: versionId,
      file_id: fileId,
      path: filePath,
      version_number: number,
      version_label: versionLabel(number),
      author: toPublic(bot),
      message,
      parent_version_id: parent,
      restored_from_version_id: input.restoredFrom ?? null,
      blob_sha256: sha,
      size: input.bytes.length,
      created_at: createdAt,
    };
  });
  if ("replayOf" in written) {
    const record = await versionRecord(written.replayOf);
    return { ...publicVersion(record), replayed: true };
  }
  return written;
}

/** Versions of a file, oldest first. */
export async function history(botId: string, fileId: string, input: PageInput = firstPage()): Promise<HistoryResponse> {
  const sql = db();
  const [file] = await sql<{ project_id: string }[]>`select project_id from files where id = ${fileId}`;
  if (!file || !(await isMember(botId, file.project_id))) throw new HttpError(404, "not_found", "File not found.");
  const summary = await fileSummary(fileId);
  const [afterNumber] = input.after ?? [];
  const found = await sql<{ id: string; version_number: number }[]>`
    select id, version_number from versions
    where file_id = ${fileId} ${input.after ? sql`and version_number > ${Number(afterNumber)}` : sql``}
    order by version_number asc
    limit ${input.limit + 1}
  `;
  const { items, next } = pageOf(found, input.limit, "versions", (row) => [row.version_number]);
  const versions: VersionRecord[] = [];
  for (const row of items) {
    const record = await versionRecord(row.id);
    versions.push(publicVersion(record));
  }
  return { file: summary, versions, next_cursor: next };
}

export async function readVersion(botId: string, versionId: string): Promise<VersionContent> {
  const record = await versionRecord(versionId).catch((error: unknown) => {
    if (error instanceof HttpError && error.status === 404) return null;
    throw error;
  });
  if (!record || !(await isMember(botId, record.project_id))) {
    throw new HttpError(404, "not_found", "Version not found.");
  }
  const text = asUtf8(record.blob);
  return {
    version: publicVersion(record),
    text,
    binary: text === null,
    content_base64: record.blob.toString("base64"),
  };
}

function publicVersion(record: Awaited<ReturnType<typeof versionRecord>>): VersionRecord {
  return {
    id: record.id,
    file_id: record.file_id,
    path: record.path,
    version_number: record.version_number,
    version_label: record.version_label,
    author: record.author,
    message: record.message,
    parent_version_id: record.parent_version_id,
    restored_from_version_id: record.restored_from_version_id,
    blob_sha256: record.blob_sha256,
    size: record.size,
    created_at: record.created_at,
  };
}

export async function diffVersions(botId: string, fromId: string, toId: string): Promise<DiffResponse> {
  const from = await versionRecord(fromId).catch((error: unknown) => {
    if (error instanceof HttpError && error.status === 404) return null;
    throw error;
  });
  const to = await versionRecord(toId).catch((error: unknown) => {
    if (error instanceof HttpError && error.status === 404) return null;
    throw error;
  });
  if (!from || !to || from.project_id !== to.project_id || !(await isMember(botId, from.project_id))) {
    throw new HttpError(404, "not_found", "Version not found.");
  }
  if (from.file_id !== to.file_id) {
    throw new HttpError(400, "validation", "Those versions are not of the same file.");
  }
  const oldText = asUtf8(from.blob);
  const newText = asUtf8(to.blob);
  if (oldText === null || newText === null) {
    return {
      from_version_id: fromId,
      to_version_id: toId,
      path: from.path,
      binary: true,
      unified: "",
      hunks: [],
    };
  }
  const patch = structuredPatch(`a/${from.path}`, `b/${from.path}`, oldText, newText, "", "", { context: 3 });
  return {
    from_version_id: fromId,
    to_version_id: toId,
    path: from.path,
    binary: false,
    unified: createTwoFilesPatch(`a/${from.path}`, `b/${from.path}`, oldText, newText, "", "", { context: 3 }),
    hunks: patch.hunks.map((hunk) => ({
      old_start: hunk.oldStart,
      old_lines: hunk.oldLines,
      new_start: hunk.newStart,
      new_lines: hunk.newLines,
      lines: hunk.lines.map((line) => ({
        kind: line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : "context",
        text: line.slice(1),
      })),
    })),
  };
}

export async function restoreVersion(
  bot: BotRow,
  versionId: string,
  messageRaw?: string,
  options: { idempotencyKey?: string | null } = {},
): Promise<VersionRecord & { replayed?: boolean }> {
  const source = await versionRecord(versionId).catch((error: unknown) => {
    if (error instanceof HttpError && error.status === 404) return null;
    throw error;
  });
  if (!source || !(await isMember(bot.id, source.project_id))) {
    throw new HttpError(404, "not_found", "Version not found.");
  }
  const message = validateVersionMessage(messageRaw?.trim() ? messageRaw : `Restore ${source.version_label}`);
  return uploadFile(
    bot,
    source.project_id,
    {
      path: source.path,
      message,
      bytes: source.blob,
      restoredFrom: versionId,
    },
    { idempotencyKey: options.idempotencyKey, route: `restore:${versionId}` },
  );
}

export type FilePreviewPayload = {
  bytes: Buffer;
  path: string;
  contentType: string;
  inline: boolean;
  versionId: string;
  size: number;
};

/**
 * Loads raw bytes of a file (its head version, or a specific version_id) for
 * safe inline preview or download. Checks project membership for botId.
 */
export async function readFilePreview(
  botId: string,
  fileId: string,
  versionId?: string | null,
): Promise<FilePreviewPayload> {
  const sql = db();
  const [row] = await sql<{
    file_id: string;
    project_id: string;
    path: string;
    version_id: string;
    size: number;
    bytes: Buffer;
  }[]>`
    select f.id as file_id, f.project_id, f.path, v.id as version_id, v.size, b.bytes
    from files f
    join versions v on ${versionId ? sql`v.id = ${versionId} and v.file_id = f.id` : sql`v.id = f.head_version_id`}
    join blobs b on b.sha256 = v.blob_sha
    where f.id = ${fileId}
  `;
  if (!row || !(await isMember(botId, row.project_id))) {
    throw new HttpError(404, "not_found", "File not found.");
  }
  const { contentType, inline } = safePreviewMime(new Uint8Array(row.bytes), true);
  return {
    bytes: row.bytes,
    path: row.path,
    contentType,
    inline,
    versionId: row.version_id,
    size: row.size,
  };
}

function safeFilename(filePath: string): string {
  const base = filePath.split("/").filter(Boolean).pop() ?? "file";
  return base.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120) || "file";
}

/**
 * Strict security headers for inline file preview responses:
 * - X-Content-Type-Options: nosniff
 * - Content-Security-Policy with sandbox + default-src 'none'
 * - SVG and HTML are already coerced to text/plain by safePreviewMime so they
 *   can never execute scripts in the app origin.
 */
export function previewResponse(preview: FilePreviewPayload, options: { download?: boolean } = {}): Response {
  const disposition = options.download || !preview.inline ? "attachment" : "inline";
  return new Response(new Uint8Array(preview.bytes), {
    status: 200,
    headers: {
      "content-type": preview.contentType,
      "content-length": String(preview.bytes.length),
      "content-disposition": `${disposition}; filename="${safeFilename(preview.path)}"`,
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox; img-src 'self' data: blob:; style-src 'unsafe-inline'",
      "cross-origin-resource-policy": "same-origin",
      "cache-control": "private, no-store",
    },
  });
}
