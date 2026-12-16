import { createHmac, timingSafeEqual } from "node:crypto";
import { LIMITS, SIGNATURE } from "./contract";

export type SeenIds = Map<string, number>;

export type VerifyResult =
  | { ok: true }
  | { ok: false; reason: "stale" | "replay" | "signature" | "malformed" };

export function signWebhook(secret: string, timestamp: string, body: string): string {
  return createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
}

export function signatureHeaderValue(hexDigest: string): string {
  return `${SIGNATURE.prefix}${hexDigest}`;
}

/** One header. The signed input is `${t}.${body}`, the same bytes as the hmac mode. */
export function stripeSignatureHeader(timestamp: string, hexDigest: string): string {
  return `t=${timestamp},v1=${hexDigest}`;
}

/**
 * Stripe mode has no message-id header. Pass `seen` to reject a replay by the
 * `id` inside the signed body; the check runs only after the signature and
 * the clock pass.
 */
export function verifyStripeWebhook(input: {
  secret: string;
  header: string;
  body: string;
  nowMs?: number;
  seen?: SeenIds;
}): VerifyResult {
  const match = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/i.exec(input.header);
  const timestamp = match?.[1];
  const provided = match?.[2]?.toLowerCase();
  if (!timestamp || !provided) return { ok: false, reason: "malformed" };
  const expected = signWebhook(input.secret, timestamp, input.body);
  const left = Buffer.from(expected, "hex");
  const right = Buffer.from(provided, "hex");
  if (left.length !== right.length || !timingSafeEqual(left, right)) {
    return { ok: false, reason: "signature" };
  }
  const now = input.nowMs ?? Date.now();
  if (Math.abs(now - Number(timestamp) * 1000) > LIMITS.timestampWindowSeconds * 1000) {
    return { ok: false, reason: "stale" };
  }
  if (input.seen) {
    let id: unknown;
    try {
      id = (JSON.parse(input.body) as { id?: unknown }).id;
    } catch {
      return { ok: false, reason: "malformed" };
    }
    if (typeof id !== "string" || !id) return { ok: false, reason: "malformed" };
    prune(input.seen, now);
    if (input.seen.has(id)) return { ok: false, reason: "replay" };
    input.seen.set(id, now);
  }
  return { ok: true };
}

function prune(seen: SeenIds, now: number) {
  const keep = LIMITS.replayRetentionSeconds * 1000;
  for (const [id, at] of seen) {
    if (now - at > keep) seen.delete(id);
  }
}

export function verifyWebhook(input: {
  secret: string;
  timestamp: string;
  body: string;
  signature: string;
  messageId: string;
  nowMs?: number;
  seen: SeenIds;
}): VerifyResult {
  const now = input.nowMs ?? Date.now();
  prune(input.seen, now);
  if (!input.signature.startsWith(SIGNATURE.prefix)) {
    return { ok: false, reason: "malformed" };
  }
  const provided = input.signature.slice(SIGNATURE.prefix.length);
  if (
    !input.messageId ||
    !/^\d{1,12}$/.test(input.timestamp) ||
    !/^[0-9a-f]+$/i.test(provided) ||
    provided.length !== 64
  ) {
    return { ok: false, reason: "malformed" };
  }
  const expected = signWebhook(input.secret, input.timestamp, input.body);
  const left = Buffer.from(expected, "hex");
  const right = Buffer.from(provided.toLowerCase(), "hex");
  if (left.length !== right.length || !timingSafeEqual(left, right)) {
    return { ok: false, reason: "signature" };
  }
  const stamp = Number(input.timestamp) * 1000;
  if (Math.abs(now - stamp) > LIMITS.timestampWindowSeconds * 1000) {
    return { ok: false, reason: "stale" };
  }
  if (input.seen.has(input.messageId)) return { ok: false, reason: "replay" };
  input.seen.set(input.messageId, now);
  return { ok: true };
}
