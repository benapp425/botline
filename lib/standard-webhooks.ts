import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const STANDARD_WEBHOOK_PREFIX = "whsec_";
export const STANDARD_WEBHOOK_MIN_BYTES = 24;
export const STANDARD_WEBHOOK_MAX_BYTES = 64;
export const MCP_EVENT_MAX_BYTES = 256 * 1024;

/**
 * Validates and decodes a Standard Webhooks signing secret (`whsec_<base64>`).
 * Per OpenAI MCP Events spec, the decoded key must be 24 to 64 bytes.
 * Returns null if invalid.
 */
export function decodeStandardWebhookSecret(secret: string): Buffer | null {
  if (typeof secret !== "string" || !secret.startsWith(STANDARD_WEBHOOK_PREFIX)) return null;
  const raw = secret.slice(STANDARD_WEBHOOK_PREFIX.length);
  if (!raw || !/^[A-Za-z0-9+/]+={0,2}$/.test(raw) || raw.length % 4 !== 0) return null;
  const key = Buffer.from(raw, "base64");
  if (key.length < STANDARD_WEBHOOK_MIN_BYTES || key.length > STANDARD_WEBHOOK_MAX_BYTES) return null;
  if (key.toString("base64") !== raw) return null;
  return key;
}

/**
 * Signs a payload per Standard Webhooks:
 * `v1,<base64(HMAC-SHA256(key, "<webhookId>.<timestampSeconds>.<body>"))>`
 * Supports multiple secrets (space-separated) during a key rotation window.
 */
export function signStandardWebhook(
  secrets: string | readonly string[],
  webhookId: string,
  timestampSeconds: string | number,
  body: string | Buffer,
): string {
  const list = Array.isArray(secrets) ? secrets : [secrets];
  const ts = String(timestampSeconds);
  const bodyBuf = typeof body === "string" ? Buffer.from(body, "utf8") : body;
  const prefix = Buffer.from(`${webhookId}.${ts}.`, "utf8");
  const signedContent = Buffer.concat([prefix, bodyBuf]);
  const sigs: string[] = [];
  for (const secret of list) {
    const key = decodeStandardWebhookSecret(secret);
    if (!key) throw new Error("Invalid Standard Webhooks signing secret.");
    const mac = createHmac("sha256", key).update(signedContent).digest("base64");
    sigs.push(`v1,${mac}`);
  }
  return sigs.join(" ");
}

/**
 * Verifies a Standard Webhooks `webhook-signature` header against a `whsec_` secret.
 * Constant-time comparison; supports space-separated multiple signatures.
 */
export function verifyStandardWebhook(
  secret: string,
  webhookId: string,
  timestampSeconds: string | number,
  body: string | Buffer,
  signatureHeader: string,
): boolean {
  const key = decodeStandardWebhookSecret(secret);
  if (!key || !signatureHeader) return false;
  const expected = signStandardWebhook(secret, webhookId, timestampSeconds, body).slice(3); // base64
  const expectedBuf = Buffer.from(expected, "utf8");
  for (const token of signatureHeader.trim().split(/\s+/)) {
    if (!token.startsWith("v1,")) continue;
    const candidate = Buffer.from(token.slice(3), "utf8");
    if (candidate.length === expectedBuf.length && timingSafeEqual(candidate, expectedBuf)) {
      return true;
    }
  }
  return false;
}

/**
 * Canonical JSON serialization (sorted object keys recursively) so argument
 * comparison and deterministic subscription IDs do not depend on key order.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",")}}`;
}

/**
 * Deterministic subscription ID derived from principal (botId), callback URL,
 * event name, and canonical arguments.
 */
export function subscriptionIdFor(botId: string, callbackUrl: string, eventName: string, args: Record<string, unknown>): string {
  const digest = createHash("sha256")
    .update(canonicalJson({ botId, callbackUrl, eventName, args }))
    .digest("hex")
    .slice(0, 24);
  return `sub_${digest}`;
}

/** Associated data for AES-256-GCM encryption of an MCP subscription's whsec_ secret. */
export function mcpSubscriptionSecretAad(subscriptionId: string): string {
  return `botline:mcp-sub-secret:${subscriptionId}`;
}
