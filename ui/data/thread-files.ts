import { versionLabel, type MessageView, type ThreadFile, type ThreadFilesResponse } from "@/lib/contract";

/**
 * Helpers for the thread Files panel: what a version can be previewed as, and
 * (for demo builds) the thread's files worked out from loaded messages the way
 * GET /api/dashboard/threads/:threadId/files does on the server.
 */

export type Preview =
  | { kind: "text" }
  | { kind: "image"; mime: "image/png" | "image/jpeg" | "image/gif" | "image/webp" }
  | { kind: "pdf" }
  | { kind: "binary" };

function startsWith(bytes: Uint8Array, signature: number[], offset = 0): boolean {
  if (bytes.length < offset + signature.length) return false;
  return signature.every((value, index) => bytes[offset + index] === value);
}

const ascii = (text: string) => Array.from(text, (char) => char.charCodeAt(0));

/**
 * What a version can be shown as, from its bytes. Text is what the server
 * decoded as UTF-8. Images and PDFs are recognised by their signature only,
 * never by the path, so a renamed file can't pass as something else. SVG is
 * text and shows as code; it is never rendered.
 */
export function previewOf(bytes: Uint8Array, text: string | null): Preview {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { kind: "image", mime: "image/png" };
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return { kind: "image", mime: "image/jpeg" };
  if (startsWith(bytes, ascii("GIF87a")) || startsWith(bytes, ascii("GIF89a"))) return { kind: "image", mime: "image/gif" };
  if (startsWith(bytes, ascii("RIFF")) && startsWith(bytes, ascii("WEBP"), 8)) return { kind: "image", mime: "image/webp" };
  if (startsWith(bytes, ascii("%PDF-"))) return { kind: "pdf" };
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
  versions?: Array<{ id: string; version_number: number }> | null;
};

type KnownProject = { id: string; name: string; files: KnownFile[] };

/**
 * Files attached in a thread's loaded messages, replies included, grouped by
 * file, newest share first. Demo builds use this; live builds ask the server,
 * which also sees messages that aren't loaded.
 */
export function threadFilesFrom(threadId: string, as: string, messages: MessageView[], projects: KnownProject[]): ThreadFilesResponse {
  const ordered = messages
    .filter((message) => message.attachment)
    .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id));
  const files = new Map<string, ThreadFile>();
  for (const message of ordered) {
    const attachment = message.attachment;
    if (!attachment) continue;
    const project = projects.find((item) => item.id === attachment.project_id);
    const file = project?.files.find((item) => item.id === attachment.file_id);
    const number =
      attachment.version_number ?? file?.versions?.find((version) => version.id === attachment.version_id)?.version_number ?? null;
    const share = {
      message_id: message.id,
      parent_id: message.parent_id ?? null,
      version_id: attachment.version_id,
      version_number: number,
      version_label: number === null ? null : versionLabel(number),
      shared_by: message.author,
      shared_at: message.created_at,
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
      shares: [share],
    });
  }
  return { thread_id: threadId, as, files: [...files.values()] };
}

/** "3 Shares", for a file shared more than once. */
export function shareCount(count: number): string {
  return count === 1 ? "1 Share" : `${count} Shares`;
}
