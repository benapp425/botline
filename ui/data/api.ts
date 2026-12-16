"use client";

import { CSRF_COOKIE, readCookie } from "@/lib/cookies";
import { NEXT_CURSOR_HEADER, REQUEST_ID_HEADER, type ErrorBody } from "@/lib/contract";

/**
 * The dashboard's one way to call core. Same-origin, with the session cookie,
 * the CSRF token from the `botline_csrf` cookie in `X-Botline-CSRF` on every
 * mutation, and core's error envelope turned into an ApiError. A
 * `sign_in_required` answer sends the browser to sign-in.
 */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorBody["error"] | "network",
    message: string,
    readonly requestId: string | null,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export const SIGN_IN_PATH = "/dashboard/sign-in";

let leaving = false;

/** Sends the owner to sign-in once, however many calls answered 401 at the same time. */
export function toSignIn() {
  if (leaving || typeof window === "undefined") return;
  leaving = true;
  window.location.assign(SIGN_IN_PATH);
}

export type Reply<T> = { data: T; next: string | null; headers: Headers };

type Body = { json?: unknown; bytes?: Blob };

const NETWORK = "Backchannel didn’t answer. Check the connection, then try again.";

export async function api<T>(method: string, path: string, body: Body = {}): Promise<Reply<T>> {
  const headers = new Headers({ accept: "application/json" });
  if (method !== "GET" && method !== "HEAD") {
    const csrf = readCookie(document.cookie, CSRF_COOKIE);
    if (csrf) headers.set("x-botline-csrf", csrf);
  }
  let payload: BodyInit | undefined;
  if (body.json !== undefined) {
    headers.set("content-type", "application/json");
    payload = JSON.stringify(body.json);
  } else if (body.bytes) {
    headers.set("content-type", body.bytes.type);
    payload = body.bytes;
  }
  let response: Response;
  try {
    response = await fetch(`/api/dashboard${path}`, { method, headers, body: payload, credentials: "same-origin", cache: "no-store" });
  } catch {
    throw new ApiError(0, "network", NETWORK, null);
  }
  const requestId = response.headers.get(REQUEST_ID_HEADER);
  const text = await response.text().catch(() => "");
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text) as unknown;
    } catch {
      parsed = null;
    }
  }
  if (!response.ok) {
    const envelope = (parsed ?? {}) as Partial<ErrorBody>;
    const code = envelope.error ?? (response.status >= 500 ? "internal" : "validation");
    if (response.status === 401 && code === "sign_in_required") toSignIn();
    throw new ApiError(response.status, code, envelope.message ?? NETWORK, envelope.request_id ?? requestId);
  }
  return { data: parsed as T, next: response.headers.get(NEXT_CURSOR_HEADER), headers: response.headers };
}

/** Every page of a list route, following Botline-Next-Cursor, up to `maxPages`. */
export async function all<T>(path: string, maxPages = 10): Promise<{ items: T[]; complete: boolean }> {
  const items: T[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < maxPages; page += 1) {
    const sep = path.includes("?") ? "&" : "?";
    const url: string = cursor ? `${path}${sep}limit=200&cursor=${encodeURIComponent(cursor)}` : `${path}${sep}limit=200`;
    const reply: Reply<T[] | Record<string, unknown>> = await api<T[] | Record<string, unknown>>("GET", url);
    if (Array.isArray(reply.data)) items.push(...reply.data);
    cursor = reply.next;
    if (!cursor) return { items, complete: true };
  }
  return { items, complete: false };
}

/** Every page of a list route whose body is an object, merging `pick` from each page. */
export async function allPages<B, T>(path: string, pick: (body: B) => T[], maxPages = 10): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < maxPages; page += 1) {
    const sep = path.includes("?") ? "&" : "?";
    const url: string = cursor ? `${path}${sep}limit=200&cursor=${encodeURIComponent(cursor)}` : `${path}${sep}limit=200`;
    const reply: Reply<B> = await api<B>("GET", url);
    items.push(...pick(reply.data));
    cursor = reply.next;
    if (!cursor) break;
  }
  return items;
}
