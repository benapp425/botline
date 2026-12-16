import { LIMITS } from "../contract";
import { HttpError } from "../http-error";

/**
 * Keyset pagination. A cursor is the sort key of the last item on a page,
 * base64url JSON, tagged with the list it belongs to so a cursor from one
 * list is refused by another. Timestamps travel as Postgres text with
 * microseconds, so ties at the same millisecond still page correctly.
 */
export type PageInput = {
  limit: number;
  /** Sort key values from the cursor, or null for the first page. */
  after: (string | number)[] | null;
};

/** Postgres expression for a timestamptz as a cursor-safe string. */
export function cursorTime(column: string): string {
  return `to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
}

export function encodeCursor(list: string, values: (string | number)[]): string {
  return Buffer.from(JSON.stringify([list, ...values]), "utf8").toString("base64url");
}

function invalid(): HttpError {
  return new HttpError(400, "validation", "Cursor is invalid.");
}

export function decodeCursor(list: string, raw: string, shape: ("string" | "number")[]): (string | number)[] {
  if (raw.length > 512 || !/^[A-Za-z0-9_-]+$/.test(raw)) throw invalid();
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  } catch {
    throw invalid();
  }
  if (!Array.isArray(parsed) || parsed[0] !== list || parsed.length !== shape.length + 1) throw invalid();
  const values = parsed.slice(1) as unknown[];
  values.forEach((value, index) => {
    const kind = shape[index];
    if (kind === "number" && (typeof value !== "number" || !Number.isSafeInteger(value))) throw invalid();
    if (kind === "string" && (typeof value !== "string" || value.length > 300)) throw invalid();
  });
  return values as (string | number)[];
}

/** Reads `limit` from a query string: default 100, clamped to 200. */
export function readLimit(params: URLSearchParams, fallback: number = LIMITS.pageDefault): number {
  const raw = params.get("limit");
  if (raw === null || raw === "") return fallback;
  if (!/^\d{1,6}$/.test(raw) || Number(raw) < 1) {
    throw new HttpError(400, "validation", `Limit must be a whole number from 1 to ${LIMITS.pageMax}.`);
  }
  return Math.min(Number(raw), LIMITS.pageMax);
}

/** Reads `limit` (default 100, clamped to 200) and `cursor` from a query string. */
export function readPage(
  params: URLSearchParams,
  list: string,
  shape: ("string" | "number")[],
  defaults: { limit?: number } = {},
): PageInput {
  const limit = readLimit(params, defaults.limit);
  const rawCursor = params.get("cursor");
  return { limit, after: rawCursor ? decodeCursor(list, rawCursor, shape) : null };
}

/** Splits a `limit + 1` result into the page and the next cursor. */
export function pageOf<T>(rows: T[], limit: number, list: string, key: (row: T) => (string | number)[]) {
  const items = rows.slice(0, limit);
  const last = items[items.length - 1];
  const next = rows.length > limit && last !== undefined ? encodeCursor(list, key(last)) : null;
  return { items, next };
}

export function firstPage(limit: number = LIMITS.pageDefault): PageInput {
  return { limit, after: null };
}
