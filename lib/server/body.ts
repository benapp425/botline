import { LIMITS } from "../contract";
import { HttpError } from "../http-error";
import { asRecord } from "../validate";

/**
 * Request body caps, in bytes of the raw body. Each is checked against
 * Content-Length before reading, then again while the stream is read, so an
 * oversized or unbounded body is never buffered past its cap.
 */
export const BODY_LIMITS = {
  /** Default for JSON routes. */
  json: 64 * 1024,
  /** A 64 KB message can grow to about 6x as JSON escapes, plus an attachment. */
  message: 512 * 1024,
  /** 1 MB as base64, or as escaped JSON text. */
  file: 8 * 1024 * 1024,
  /** A 2 MB picture as base64 in JSON, or as a multipart part with other fields. */
  avatar: 3 * 1024 * 1024,
  /** Raw image/* bytes. */
  avatarRaw: LIMITS.avatarBytes,
  /** Sign-in form or JSON. */
  signIn: 16 * 1024,
} as const;

const cache = new WeakMap<Request, Buffer>();

function tooLarge(): HttpError {
  return new HttpError(413, "payload_too_large", "Request body is too large.");
}

/** Reads the raw body once, up to `limit` bytes. Later reads of the same request reuse it. */
export async function readBytes(req: Request, limit: number): Promise<Buffer> {
  const cached = cache.get(req);
  if (cached) {
    if (cached.length > limit) throw tooLarge();
    return cached;
  }
  const declared = req.headers.get("content-length");
  if (declared !== null) {
    const size = Number(declared);
    if (!Number.isFinite(size) || size < 0) throw new HttpError(400, "validation", "Content-Length is invalid.");
    if (size > limit) throw tooLarge();
  }
  if (!req.body) {
    const empty = Buffer.alloc(0);
    cache.set(req, empty);
    return empty;
  }
  const reader = req.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => undefined);
      throw tooLarge();
    }
    chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
  }
  const bytes = Buffer.concat(chunks, total);
  cache.set(req, bytes);
  return bytes;
}

export async function readText(req: Request, limit: number = BODY_LIMITS.json): Promise<string> {
  return (await readBytes(req, limit)).toString("utf8");
}

export async function readJson(req: Request, limit: number = BODY_LIMITS.json): Promise<Record<string, unknown>> {
  const text = await readText(req, limit);
  if (!text) return {};
  try {
    return asRecord(JSON.parse(text) as unknown);
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, "validation", "Request body is not JSON.");
  }
}

/** Parses multipart or urlencoded form data from a body that was read under `limit`. */
export async function readForm(req: Request, limit: number): Promise<FormData> {
  const bytes = await readBytes(req, limit);
  const type = req.headers.get("content-type") ?? "";
  try {
    return await new Response(new Uint8Array(bytes), { headers: { "content-type": type } }).formData();
  } catch {
    throw new HttpError(400, "validation", "Request body is not form data.");
  }
}

/** Decodes base64 after checking the encoded length, so an oversized string is not decoded. */
export function decodeBase64Capped(raw: string, maxBytes: number, message: string): Buffer {
  if (raw.length > Math.ceil(maxBytes / 3) * 4 + 4) throw new HttpError(413, "payload_too_large", message);
  const bytes = Buffer.from(raw, "base64");
  if (bytes.length > maxBytes) throw new HttpError(413, "payload_too_large", message);
  return bytes;
}
