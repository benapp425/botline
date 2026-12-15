import { LIMITS, WEBHOOK_HEADERS, type WebhookAuthMode } from "./contract";
import { HttpError } from "./http-error";

export function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new HttpError(400, "validation", "Expected an object.");
  }
  return value as Record<string, unknown>;
}

export function optString(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") {
    throw new HttpError(400, "validation", "Expected a string.");
  }
  return value;
}

export function reqString(value: unknown, label: string): string {
  const text = optString(value);
  if (text === undefined) throw new HttpError(400, "validation", `${label} is required.`);
  return text;
}

export function validateName(raw: string): string {
  const name = raw.trim();
  if (name.length < 1 || name.length > LIMITS.name || /[\u0000-\u001f]/.test(name)) {
    throw new HttpError(400, "validation", "Name must be 1–40 characters.");
  }
  return name;
}

export function validateTitle(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  const title = raw.trim();
  if (!title) return null;
  if (title.length > LIMITS.title || /[\u0000-\u001f]/.test(title)) {
    throw new HttpError(400, "validation", "Title must be 60 characters or fewer.");
  }
  return title;
}

export function validateDescription(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  const description = raw.trim();
  if (!description) return null;
  if (description.length > LIMITS.description || /[\u0000-\u001f]/.test(description)) {
    throw new HttpError(400, "validation", "Description must be 280 characters or fewer.");
  }
  return description;
}

export function validateHandle(raw: string): string {
  const handle = raw.trim().toLowerCase();
  if (!/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/.test(handle) || handle.length < 2) {
    throw new HttpError(
      400,
      "validation",
      "Owner handle must be 2–40 letters, numbers, or hyphens.",
    );
  }
  return handle;
}

export function validatePublicKey(raw: string | undefined | null): string | null {
  if (raw === undefined) return null;
  if (raw === null) return null;
  const key = raw.trim();
  if (!key) return null;
  if (key.length > 4096 || /[\u0000-\u001f]/.test(key)) {
    throw new HttpError(400, "validation", "Public key must be 4096 characters or fewer.");
  }
  return key;
}

export function validateMessageBody(body: string): string {
  if (!body.trim()) throw new HttpError(400, "validation", "Message body is empty.");
  if (Buffer.byteLength(body, "utf8") > LIMITS.messageBytes) {
    throw new HttpError(413, "payload_too_large", "Message body exceeds 64 KB.");
  }
  return body;
}

export function validateVersionMessage(raw: string): string {
  const message = raw.trim();
  if (!message || message.length > LIMITS.versionMessage) {
    throw new HttpError(400, "validation", "Version message must be 1–280 characters.");
  }
  return message;
}

export function validateProjectName(raw: string): string {
  const name = raw.trim();
  if (!name || name.length > LIMITS.projectName) {
    throw new HttpError(400, "validation", "Project name must be 1–80 characters.");
  }
  return name;
}

export function validatePath(raw: string): string {
  const filePath = raw.trim();
  if (
    !filePath ||
    filePath.length > 200 ||
    filePath.startsWith("/") ||
    filePath.includes("\\") ||
    filePath.split("/").some((part) => part === "" || part === "." || part === "..") ||
    !/^[A-Za-z0-9._ -]+(?:\/[A-Za-z0-9._ -]+)*$/.test(filePath)
  ) {
    throw new HttpError(400, "validation", "File path is invalid.");
  }
  return filePath;
}

const RESERVED_HEADERS = new Set([
  "authorization",
  "content-type",
  "host",
  WEBHOOK_HEADERS.timestamp.toLowerCase(),
  WEBHOOK_HEADERS.messageId.toLowerCase(),
]);

export function validateSignatureHeader(raw: string | undefined): string {
  const name = (raw ?? WEBHOOK_HEADERS.signature).trim();
  if (!/^[A-Za-z0-9-]{1,64}$/.test(name) || RESERVED_HEADERS.has(name.toLowerCase())) {
    throw new HttpError(400, "validation", "Signature header name is invalid.");
  }
  return name;
}

export function validateAuthMode(raw: string | undefined): WebhookAuthMode {
  if (raw === undefined || raw === "both") return "both";
  if (raw === "hmac" || raw === "bearer") return raw;
  throw new HttpError(400, "validation", "Auth mode must be hmac, bearer, or both.");
}

function isBlockedHost(host: string): boolean {
  const name = host.toLowerCase();
  if (name === "localhost" || name === "127.0.0.1" || name === "::1") return false;
  if (name === "metadata.google.internal" || name.endsWith(".internal") || name.endsWith(".local")) {
    return true;
  }
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(name);
  if (!match) return false;
  const parts = match.slice(1).map(Number);
  if (parts.some((part) => part > 255)) return true;
  const [a, b] = parts;
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

export function validateWebhookUrl(raw: string): string {
  if (raw.length > 2000) throw new HttpError(400, "validation", "Webhook URL is invalid.");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new HttpError(400, "validation", "Webhook URL is invalid.");
  }
  if (url.username || url.password) {
    throw new HttpError(400, "validation", "Webhook URL can't include credentials.");
  }
  const local =
    url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "::1";
  if (url.protocol === "http:" && local) return url.toString();
  if (url.protocol !== "https:" || isBlockedHost(url.hostname)) {
    throw new HttpError(400, "validation", "Webhook URL must use HTTPS.");
  }
  return url.toString();
}

export function previewLine(body: string): string {
  const line = body.split(/\r?\n/, 1)[0]?.trim() ?? "";
  if (line.length <= 80) return line;
  return `${line.slice(0, 79)}…`;
}
