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

export function getDataKey(): Buffer {
  const fromEnv = process.env.BOTLINE_DATA_KEY;
  if (fromEnv) {
    const buf = Buffer.from(fromEnv, "base64");
    if (buf.length !== 32) {
      throw new Error("BOTLINE_DATA_KEY must be 32 bytes, base64.");
    }
    return buf;
  }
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

export function encryptString(plain: string): Buffer {
  const key = getDataKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([Buffer.from([1]), iv, tag, enc]);
}

export function decryptString(payload: Buffer): string {
  const key = getDataKey();
  if (payload[0] !== 1 || payload.length < 29) {
    throw new Error("Unknown ciphertext.");
  }
  const iv = payload.subarray(1, 13);
  const tag = payload.subarray(13, 29);
  const enc = payload.subarray(29);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString("utf8");
}
