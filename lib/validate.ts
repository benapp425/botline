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
  if (raw === "hmac" || raw === "bearer" || raw === "stripe") return raw;
  throw new HttpError(400, "validation", "Auth mode must be hmac, bearer, both, or stripe.");
}

export { validateWebhookUrl } from "./webhook-target";

export function previewLine(body: string): string {
  const line = body.split(/\r?\n/, 1)[0]?.trim() ?? "";
  if (line.length <= 80) return line;
  return `${line.slice(0, 79)}…`;
}

export function validateGroupTitle(raw: string): string {
  const title = raw.trim();
  if (!title || title.length > LIMITS.groupTitle || /[\u0000-\u001f]/.test(title)) {
    throw new HttpError(400, "validation", `Group title must be 1–${LIMITS.groupTitle} characters.`);
  }
  return title;
}

export function optStringArray(value: unknown, label: string): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new HttpError(400, "validation", `${label} must be an array of strings.`);
  }
  return value.map((item) => item.trim()).filter(Boolean);
}
