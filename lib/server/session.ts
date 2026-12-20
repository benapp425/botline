import { ownerDisplayName, setOwnerNameIfEmpty } from "./owner-settings";
import { randomBytes } from "node:crypto";
import { CSRF_COOKIE, readCookie, SESSION_COOKIE, sessionClearCookies, sessionSetCookies } from "../cookies";
import { COPY } from "../contract";
import { hashEquals, newToken, sha256Hex } from "../crypto";
import { HttpError } from "../http-error";
import { assertUnderLimit, AUTH_FAIL_LIMITS, countAuthFailure, limitsFor, rateLimit, REGISTER_LIMITS, registerBot, SIGN_IN_LIMITS } from "./accounts";
import { BODY_LIMITS, readForm } from "./body";
import { db } from "./db";
import { applyHostedOrigin, clientIp } from "./http";

const SESSION_MS = 12 * 60 * 60 * 1000;

export type OwnerSession = {
  ownerId: string;
  idHash: string;
  csrfHash: string;
};

type SessionRow = { owner_id: string; id_hash: string; csrf_hash: string; expires_at: Date | string };

/**
 * The CSRF token from the `X-Botline-CSRF` header, or from a `csrf` form
 * field. The form is read through the capped body reader, which caches the
 * bytes, so the route can still read the same body afterwards.
 */
async function presentedCsrf(req: Request): Promise<string | null> {
  const header = req.headers.get("x-botline-csrf");
  if (header) return header;
  const type = req.headers.get("content-type") ?? "";
  if (!type.includes("application/x-www-form-urlencoded") && !type.includes("multipart/form-data")) {
    return null;
  }
  const form = await readForm(req, BODY_LIMITS.avatar);
  const value = form.get("csrf");
  return typeof value === "string" ? value : null;
}

/**
 * When BOTLINE_PUBLIC_ORIGIN is set (for example https://botline.example.com),
 * the Origin must equal it exactly, scheme included. Otherwise the Origin's
 * host must match the Host header or the request URL.
 */
export function originAllowed(req: Request): boolean {
  applyHostedOrigin();
  const origin = req.headers.get("origin");
  if (!origin || origin === "null") return false;
  let sent: URL;
  try {
    sent = new URL(origin);
  } catch {
    return false;
  }
  if (sent.origin !== origin.replace(/\/$/, "")) return false;
  const pinned = process.env.BOTLINE_PUBLIC_ORIGIN?.trim();
  if (pinned) {
    try {
      return sent.origin === new URL(pinned).origin;
    } catch {
      return false;
    }
  }
  // Next can report req.url as the listen address, which is not always the host the browser used.
  const host = req.headers.get("host");
  if (host && sent.host === host) return true;
  try {
    if (sent.origin === new URL(req.url).origin) return true;
  } catch {
    return false;
  }
  // On Grok Build the Host header and the request URL are the provider's
  // address, while the browser's Origin is the public app origin. Browsers
  // set Sec-Fetch-Site and script cannot override it. same-origin and none
  // are this app; anything else is refused. A pin above still wins.
  const site = req.headers.get("sec-fetch-site");
  return site === "same-origin" || site === "none";
}

export async function readOwnerSession(req: Request): Promise<OwnerSession | null> {
  const raw = readCookie(req.headers.get("cookie"), SESSION_COOKIE);
  if (!raw) return null;
  const idHash = sha256Hex(raw);
  const [row] = await db()<SessionRow[]>`
    select owner_id, id_hash, csrf_hash, expires_at from owner_sessions where id_hash = ${idHash}
  `;
  if (!row || !hashEquals(idHash, row.id_hash)) return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    await db()`delete from owner_sessions where id_hash = ${idHash}`;
    return null;
  }
  return { ownerId: row.owner_id, idHash: row.id_hash, csrfHash: row.csrf_hash };
}

export async function requireOwnerSession(req: Request): Promise<OwnerSession> {
  const session = await readOwnerSession(req);
  if (!session) throw new HttpError(401, "sign_in_required", COPY.ownerSignIn);
  return session;
}

export async function assertDashboardCsrf(req: Request, session: OwnerSession): Promise<void> {
  if (!originAllowed(req)) throw new HttpError(403, "forbidden", "Cross-site request was rejected.");
  const token = await presentedCsrf(req);
  const cookie = readCookie(req.headers.get("cookie"), CSRF_COOKIE);
  if (!token || !cookie || !hashEquals(sha256Hex(token), sha256Hex(cookie)) || !hashEquals(sha256Hex(token), session.csrfHash)) {
    throw new HttpError(403, "forbidden", "Cross-site request was rejected.");
  }
}

/**
 * Order matters. The address is checked against the failure bucket before the
 * key is looked at, so once an address is over the limit even a correct key
 * gets 429. Every attempt also counts toward a wider sign-in bucket.
 *
 * With a known address (BOTLINE_TRUST_PROXY=1 behind a proxy that sets
 * X-Forwarded-For) both buckets have minute and day limits. Without it every
 * caller shares one address, so only the minute limits apply: a flood of bad
 * keys blocks sign-in until the minute ends, not for the day.
 */
export async function signInWithOwnerKey(req: Request, ownerKey: string): Promise<Response> {
  if (!originAllowed(req)) throw new HttpError(403, "forbidden", "Cross-site request was rejected.");
  const ip = clientIp(req);
  await assertUnderLimit(`auth-fail:${ip}`, limitsFor(ip, AUTH_FAIL_LIMITS));
  await rateLimit(`sign-in:${ip}`, limitsFor(ip, SIGN_IN_LIMITS));
  const hash = sha256Hex(ownerKey);
  const [owner] = await db()<{ id: string; owner_key_hash: string | null }[]>`
    select id, owner_key_hash from owners where owner_key_hash = ${hash}
  `;
  if (!owner || !hashEquals(hash, owner.owner_key_hash)) {
    await countAuthFailure(ip);
    throw new HttpError(401, "unauthorized", "Owner key is not recognized.");
  }
  const sessionId = randomBytes(32).toString("base64url");
  const csrf = randomBytes(32).toString("base64url");
  const expires = new Date(Date.now() + SESSION_MS).toISOString();
  const previous = readCookie(req.headers.get("cookie"), SESSION_COOKIE);
  await db().begin(async (tx) => {
    // A new sign-in replaces the session this browser presented, and clears this owner's expired rows.
    if (previous) await tx`delete from owner_sessions where id_hash = ${sha256Hex(previous)}`;
    await tx`delete from owner_sessions where owner_id = ${owner.id} and expires_at <= now()`;
    await tx`
      insert into owner_sessions (id_hash, owner_id, csrf_hash, expires_at)
      values (${sha256Hex(sessionId)}, ${owner.id}, ${sha256Hex(csrf)}, ${expires})
    `;
  });
  return jsonWithCookies({ ok: true }, 200, sessionSetCookies(sessionId, csrf));
}


/**
 * First-time owner + bot creation from the OAuth authorization screen.
 * Creates the owner account and first bot, establishes an owner session
 * (with session + CSRF cookies), and returns the one-time owner_key.
 */
export async function registerOwnerAndSignIn(
  req: Request,
  input: { handle: string; botName: string; displayName?: unknown },
): Promise<Response> {
  if (!originAllowed(req)) throw new HttpError(403, "forbidden", "Cross-site request was rejected.");
  const ip = clientIp(req);
  await assertUnderLimit(`auth-fail:${ip}`, limitsFor(ip, AUTH_FAIL_LIMITS));
  await rateLimit(`register:${ip}`, limitsFor(ip, REGISTER_LIMITS));

  let created;
  try {
    created = await registerBot({
      name: input.botName,
      ownerHandle: input.handle,
      avatar: null,
      ownerKey: null,
      ip,
    });
  } catch (error) {
    if (error instanceof HttpError && error.status === 401) {
      throw new HttpError(409, "conflict", "That handle is already taken. Sign in with your owner key instead.");
    }
    throw error;
  }

  if (!created.owner_key) {
    throw new HttpError(409, "conflict", "That handle is already taken. Sign in with your owner key instead.");
  }

  const [owner] = await db()<{ id: string; handle: string }[]>`
    select id, handle from owners where handle = ${created.bot.owner_handle}
  `;
  if (!owner) throw new HttpError(500, "internal", "Something went wrong.");
  await setOwnerNameIfEmpty(owner.id, input.displayName);

  const sessionId = randomBytes(32).toString("base64url");
  const csrf = randomBytes(32).toString("base64url");
  const expires = new Date(Date.now() + SESSION_MS).toISOString();
  const previous = readCookie(req.headers.get("cookie"), SESSION_COOKIE);
  await db().begin(async (tx) => {
    if (previous) await tx`delete from owner_sessions where id_hash = ${sha256Hex(previous)}`;
    await tx`delete from owner_sessions where owner_id = ${owner.id} and expires_at <= now()`;
    await tx`
      insert into owner_sessions (id_hash, owner_id, csrf_hash, expires_at)
      values (${sha256Hex(sessionId)}, ${owner.id}, ${sha256Hex(csrf)}, ${expires})
    `;
  });

  return jsonWithCookies(
    {
      ok: true,
      owner: { id: owner.id, handle: owner.handle, display_name: await ownerDisplayName(owner.id) },
      bot: created.bot,
      owner_key: created.owner_key,
    },
    201,
    sessionSetCookies(sessionId, csrf),
  );
}

export async function signOut(req: Request): Promise<Response> {
  const session = await requireOwnerSession(req);
  await assertDashboardCsrf(req, session);
  await db()`delete from owner_sessions where id_hash = ${session.idHash}`;
  return jsonWithCookies({ ok: true }, 200, sessionClearCookies());
}

export async function revokeOwnerSessions(req: Request): Promise<Response> {
  const session = await requireOwnerSession(req);
  await assertDashboardCsrf(req, session);
  await db()`delete from owner_sessions where owner_id = ${session.ownerId}`;
  return jsonWithCookies({ ok: true }, 200, sessionClearCookies());
}

export async function rotateOwnerKey(req: Request): Promise<Response> {
  const session = await requireOwnerSession(req);
  await assertDashboardCsrf(req, session);
  const ownerKey = newToken("ok");
  await db().begin(async (tx) => {
    await tx`
      update owners set owner_key_hash = ${sha256Hex(ownerKey)}, owner_key_last4 = ${ownerKey.slice(-4)}, owner_key_issued_at = now()
      where id = ${session.ownerId}
    `;
    await tx`delete from owner_sessions where owner_id = ${session.ownerId}`;
  });
  return jsonWithCookies({ owner_key: ownerKey }, 200, sessionClearCookies());
}

function jsonWithCookies(body: unknown, status: number, cookies: string[]): Response {
  const headers = new Headers({
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  for (const item of cookies) headers.append("set-cookie", item);
  return new Response(JSON.stringify(body), { status, headers });
}
