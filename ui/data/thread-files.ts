import { messageLine, versionLabel, type FileKind, type MessageView, type PublicBot, type ThreadFile, type ThreadFilesResponse } from "@/lib/contract";
import { signatureOf, type ImageMime } from "@/lib/file-kind";

/**
 * Helpers for the thread Files panel: what a version can be previewed as, and
 * (for demo builds) the thread's files worked out from loaded messages the way
 * GET /api/dashboard/threads/:threadId/files does on the server.
 */

export type Preview = { kind: "image"; mime: ImageMime } | { kind: "pdf" } | { kind: "text" } | { kind: "binary" };

/**
 * What a version can be shown as, from its bytes. Text is what the server
 * decoded as UTF-8. Images and PDFs are recognised by their signature only,
 * never by the path, so a renamed file can't pass as something else. SVG is
 * text and shows as code; it is never rendered.
 */
export function previewOf(bytes: Uint8Array, text: string | null): Preview {
  const signature = signatureOf(bytes);
  if (signature) return signature;
  if (text !== null) return { kind: "text" };
  return { kind: "binary" };
}

export function base64Bytes(encoded: string): Uint8Array {
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function utf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** Lines shown in a text preview before it is cut short. */
export const PREVIEW_LINES = 2000;

type KnownFile = {
  id: string;
  project_id: string;
  path: string;
  head_version_id: string;
  version_number: number;
  size: number;
  versions?: Array<{ id: string; version_number: number; author?: PublicBot; text?: string | null; binary?: boolean }> | null;
};

type KnownProject = { id: string; name: string; files: KnownFile[] };

/**
 * Files attached in a thread's loaded messages, replies included, grouped by
 * file, newest share first. Demo builds use this; live builds ask the server,
 * which also sees messages that aren't loaded and silent workspace uploads.
 */
export function threadFilesFrom(threadId: string, as: string, messages: MessageView[], projects: KnownProject[]): ThreadFilesResponse {
  const ordered = messages
    .filter((message) => (message.attachments && message.attachments.length > 0) || Boolean(message.attachment))
    .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id));
  const files = new Map<string, ThreadFile>();
  for (const message of ordered) {
    const list = message.attachments && message.attachments.length > 0
      ? message.attachments
      : message.attachment
        ? [message.attachment]
        : [];
    for (const attachment of list) {
      const project = projects.find((item) => item.id === attachment.project_id);
      const file = project?.files.find((item) => item.id === attachment.file_id);
      const shared = file?.versions?.find((version) => version.id === attachment.version_id);
      const number = attachment.version_number ?? shared?.version_number ?? null;
      const share = {
        message_id: message.id,
        parent_id: message.parent_id ?? null,
        version_id: attachment.version_id,
        version_number: number,
        version_label: number === null ? null : versionLabel(number),
        shared_by: message.author,
        version_author: project && file ? (shared?.author ?? null) : null,
        shared_at: message.created_at,
        message_line: messageLine(message.body),
      };
      const known = files.get(attachment.file_id);
      if (known) {
        known.shares.push(share);
        known.share_count += 1;
        continue;
      }
      files.set(attachment.file_id, {
        project_id: attachment.project_id,
        project_name: project && file ? project.name : null,
        file_id: attachment.file_id,
        path: file?.path ?? attachment.path,
        available: Boolean(project && file),
        head_version_id: file?.head_version_id ?? null,
        head_version_number: file?.version_number ?? null,
        head_version_label: file ? versionLabel(file.version_number) : null,
        size: file?.size ?? null,
        share_count: 1,
        last_shared_at: message.created_at,
        kind: file ? demoKind(shared) : null,
        shares: [share],
        source: "shared",
      });
    }
  }
  return { thread_id: threadId, as, files: [...files.values()] };
}

/** Demo versions are text unless marked binary; the seed has no images or PDFs. */
function demoKind(version: { text?: string | null; binary?: boolean } | undefined): FileKind | null {
  if (!version) return null;
  return version.binary ? "binary" : "text";
}

/** "3 Shares", for a file shared more than once. */
export function shareCount(count: number): string {
  return count === 1 ? "1 Share" : `${count} Shares`;
}

/**
 * A Files row's line 2: the newest shared version's label (or head version for
 * workspace-only files), then who wrote it, or "Unavailable" when the bot can
 * no longer read the file.
 */
export function rowDetail(file: ThreadFile): { version: string | null; author: PublicBot | null; unavailable: boolean; spoken: string | null } {
  const latest = file.shares[0];
  const version = latest
    ? (latest.version_label ?? (latest.version_number !== null ? versionLabel(latest.version_number) : null))
    : (file.head_version_label ?? (file.head_version_number !== null ? versionLabel(file.head_version_number) : null));
  const author = file.available ? (latest?.version_author ?? file.uploaded_by ?? null) : null;
  if (!file.available) return { version, author: null, unavailable: true, spoken: version ? `${version} unavailable` : "unavailable" };
  const spoken = version && author ? `${version} by ${author.name}` : (version ?? author?.name ?? null);
  return { version, author, unavailable: false, spoken };
}
