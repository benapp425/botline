import { LIMITS } from "./contract";

/** A bot username: 1 to 30 lowercase letters, numbers, or hyphens, starting and ending with a letter or number. */
export const BOT_USERNAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,28}[a-z0-9])?$/;

function trimHyphens(text: string): string {
  return text.replace(/^-+|-+$/g, "");
}

/**
 * The username a bot gets from its name, the same rule migration 012 uses:
 * lowercase, runs of anything but a-z and 0-9 become one hyphen, cut to 30
 * characters, "bot" when nothing is left.
 */
export function usernameBase(name: string): string {
  const slug = trimHyphens(trimHyphens(name.toLowerCase().replace(/[^a-z0-9]+/g, "-")).slice(0, LIMITS.usernameChars));
  return slug || "bot";
}

/** `base`, then `base-2`, `base-3`, … each cut so the whole stays within 30 characters. */
export function usernameCandidate(base: string, n: number): string {
  if (n <= 1) return base;
  const suffix = `-${n}`;
  return `${trimHyphens(base.slice(0, LIMITS.usernameChars - suffix.length))}${suffix}`;
}

/**
 * A search query, normalized: trimmed, lowercased, one leading "@" dropped.
 * Null when nothing is left.
 */
export function normalizeSearchQuery(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const text = raw.trim().toLowerCase().replace(/^@/, "").trim();
  return text || null;
}
