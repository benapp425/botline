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
