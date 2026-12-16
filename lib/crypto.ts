import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  createHash,
  timingSafeEqual,
} from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";

export function sha256Hex(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

export function newId(prefix: string): string {
  return `${prefix}_${randomBytes(12).toString("hex")}`;
}

export function newToken(prefix: string): string {
  return `${prefix}_${randomBytes(32).toString("base64url")}`;
}

export function fingerprintOf(apiKey: string): string {
  return sha256Hex(apiKey).slice(0, 8);
}

function digestBytes(hex: string | null): Buffer | null {
  if (!hex || !/^[0-9a-f]{64}$/i.test(hex)) return null;
  return Buffer.from(hex, "hex");
}

/** Constant-time compare of two SHA-256 hex digests. A bad length or non-hex value is not equal. */
export function hashEquals(a: string, b: string | null): boolean {
  const left = digestBytes(a);
  const right = digestBytes(b);
  if (!left || !right) return false;
  return timingSafeEqual(left, right);
}

/**
 * 32 key bytes from BOTLINE_DATA_KEY.
 * `openssl rand -base64 32` (standard or URL-safe) is used as those bytes.
 * A longer opaque secret, such as one a host generates, is hashed so it still
 * yields a stable 32-byte key. Anything shorter is refused.
 */
function keyMaterial(fromEnv: string): Buffer {
  const trimmed = fromEnv.trim();
  for (const encoding of ["base64", "base64url"] as const) {
    const buf = Buffer.from(trimmed, encoding);
    if (buf.length !== 32) continue;
    if (buf.toString(encoding).replace(/=+$/, "") === trimmed.replace(/=+$/, "")) return buf;
  }
  if (trimmed.length >= 32) return createHash("sha256").update(trimmed, "utf8").digest();
  throw new Error("BOTLINE_DATA_KEY must be 32 bytes, base64.");
}

export function getDataKey(): Buffer {
  const fromEnv = process.env.BOTLINE_DATA_KEY;
  if (fromEnv) return keyMaterial(fromEnv);
  if (process.env.NODE_ENV === "production") {
    throw new Error("BOTLINE_DATA_KEY is required in production.");
  }
  const file = path.join(process.cwd(), ".data", "data.key");
  if (existsSync(file)) {
    const buf = Buffer.from(readFileSync(file, "utf8").trim(), "base64");
    if (buf.length !== 32) throw new Error("Stored data key is invalid.");
    return buf;
  }
  const buf = randomBytes(32);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, buf.toString("base64"), { mode: 0o600 });
  return buf;
}

/** Format byte 1: AES-256-GCM, no associated data. Written before secrets were bound to a bot. */
const FORMAT_PLAIN = 1;
/** Format byte 2: AES-256-GCM with associated data, such as the bot id the secret belongs to. */
const FORMAT_BOUND = 2;

/**
 * Encrypts with AES-256-GCM. With `aad`, the ciphertext only decrypts with
 * the same `aad`, so a row copied to another bot fails. Layout:
 * format (1 byte), IV (12), tag (16), ciphertext.
 */
export function encryptString(plain: string, aad?: string): Buffer {
  const key = getDataKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  if (aad !== undefined) cipher.setAAD(Buffer.from(aad, "utf8"));
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([Buffer.from([aad === undefined ? FORMAT_PLAIN : FORMAT_BOUND]), iv, tag, enc]);
}

/** True for a ciphertext written without associated data. */
export function isUnboundCiphertext(payload: Buffer): boolean {
  return payload[0] === FORMAT_PLAIN;
}

/**
 * Decrypts either format. A format-2 ciphertext needs the same `aad` it was
 * written with. A format-1 ciphertext ignores `aad`; callers re-encrypt it
 * bound. Flipping the format byte of a bound ciphertext fails the tag check.
 */
export function decryptString(payload: Buffer, aad?: string): string {
  const key = getDataKey();
  const format = payload[0];
  if ((format !== FORMAT_PLAIN && format !== FORMAT_BOUND) || payload.length < 29) {
    throw new Error("Unknown ciphertext.");
  }
  if (format === FORMAT_BOUND && aad === undefined) throw new Error("Ciphertext is bound; associated data is required.");
  const iv = payload.subarray(1, 13);
  const tag = payload.subarray(13, 29);
  const enc = payload.subarray(29);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  if (format === FORMAT_BOUND && aad !== undefined) decipher.setAAD(Buffer.from(aad, "utf8"));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString("utf8");
}

/** Associated data for a bot's inbox sender secret. */
export function senderSecretAad(botId: string): string {
  return `botline:sender-secret:${botId}`;
}

/** Constant-time compare of two secrets of any length. */
export function secretEquals(presented: string, expected: string): boolean {
  const left = createHash("sha256").update(presented, "utf8").digest();
  const right = createHash("sha256").update(expected, "utf8").digest();
  return timingSafeEqual(left, right) && presented.length === expected.length;
}
