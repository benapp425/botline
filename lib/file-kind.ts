import type { FileKind } from "./contract";

/**
 * What a version is, from its bytes. Shared by the server (the Files list's
 * `kind`) and the dashboard (previews and thumbnails), so both agree. Images
 * and PDFs are recognised by their signature only, never by the path, so a
 * renamed file can't pass as something else. SVG is text.
 */

export type ImageMime = "image/png" | "image/jpeg" | "image/gif" | "image/webp";

function startsWith(bytes: Uint8Array, signature: number[], offset = 0): boolean {
  if (bytes.length < offset + signature.length) return false;
  return signature.every((value, index) => bytes[offset + index] === value);
}

const ascii = (text: string) => Array.from(text, (char) => char.charCodeAt(0));

/** An image or PDF signature at the start of the bytes, else null. */
export function signatureOf(bytes: Uint8Array): { kind: "image"; mime: ImageMime } | { kind: "pdf" } | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { kind: "image", mime: "image/png" };
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return { kind: "image", mime: "image/jpeg" };
  if (startsWith(bytes, ascii("GIF87a")) || startsWith(bytes, ascii("GIF89a"))) return { kind: "image", mime: "image/gif" };
  if (startsWith(bytes, ascii("RIFF")) && startsWith(bytes, ascii("WEBP"), 8)) return { kind: "image", mime: "image/webp" };
  if (startsWith(bytes, ascii("%PDF-"))) return { kind: "pdf" };
  return null;
}

/** Bytes read from the start of a version to tell its kind. */
export const KIND_PREFIX_BYTES = 4096;

/**
 * A version's kind from its first bytes. Text follows the server's rule for
 * `text` (UTF-8, no NUL byte); when only a prefix was read (`complete` false),
 * a multi-byte character cut at its end doesn't count against it. A version
 * longer than the prefix is judged by the prefix alone.
 */
export function kindOf(prefix: Uint8Array, complete: boolean): FileKind {
  const signature = signatureOf(prefix);
  if (signature) return signature.kind;
  if (prefix.includes(0)) return "binary";
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(prefix, { stream: !complete });
    return "text";
  } catch {
    return "binary";
  }
}

/**
 * Safe Content-Type for inline preview responses, derived strictly from magic
 * bytes (never the file extension). SVG, HTML, and all UTF-8 text are served
 * as text/plain so they can never execute scripts in the app origin.
 */
export function safePreviewMime(
  bytes: Uint8Array,
  complete = true,
): { contentType: string; inline: boolean; kind: FileKind } {
  const signature = signatureOf(bytes);
  if (signature?.kind === "image") return { contentType: signature.mime, inline: true, kind: "image" };
  if (signature?.kind === "pdf") return { contentType: "application/pdf", inline: true, kind: "pdf" };
  if (kindOf(bytes, complete) === "text") return { contentType: "text/plain; charset=utf-8", inline: true, kind: "text" };
  return { contentType: "application/octet-stream", inline: false, kind: "binary" };
}

/** MIME type stored on message attachments, derived from bytes. */
export function mimeOf(bytes: Uint8Array, complete = true): string {
  const { contentType } = safePreviewMime(bytes, complete);
  return contentType.split(";")[0] ?? "application/octet-stream";
}
