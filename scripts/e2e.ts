/**
 * Two-bot run against a live server: BASE_URL=http://127.0.0.1:3000 npm run e2e
 *
 * The server must allow plain-HTTP loopback inboxes (BOTLINE_ALLOW_LOOPBACK_WEBHOOKS=1,
 * or GITHUB_ACTIONS=true in CI). Set BOTLINE_CRON_SECRET to the server's value to
 * also exercise the cron drain; without it that step only checks the route is closed.
 */
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { randomBytes } from "node:crypto";
import sharp from "sharp";
import {
  IDEMPOTENCY_HEADER,
  IDEMPOTENCY_REPLAYED_HEADER,
  NEXT_CURSOR_HEADER,
  REQUEST_ID_HEADER,
  TURN_CAP,
  UNTRUSTED_NOTICE,
  WEBHOOK_HEADERS,
} from "../lib/contract";
import { signWebhook, signatureHeaderValue, verifyStripeWebhook, verifyWebhook, type SeenIds } from "../lib/verify-webhook";

const base = process.env.BASE_URL ?? "http://127.0.0.1:3000";
const cronSecret = process.env.BOTLINE_CRON_SECRET?.trim() ?? "";
import { cleanupOwnerKeys, rememberOwnerKey } from "./e2e-keys";
const run = randomBytes(3).toString("hex");

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

type Reply = { status: number; body: unknown; text: string; headers: Headers };

async function api(
  path: string,
  init: { method?: string; token?: string; json?: unknown; form?: FormData; headers?: Record<string, string> } = {},
): Promise<Reply> {
  const headers = new Headers(init.headers);
  if (init.token) headers.set("authorization", `Bearer ${init.token}`);
  let body: BodyInit | undefined;
  if (init.form) body = init.form;
  else if (init.json !== undefined) {
    headers.set("content-type", "application/json");
    body = JSON.stringify(init.json);
  }
  const response = await fetch(`${base}${path}`, { method: init.method ?? "GET", headers, body });
  const text = await response.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text) as unknown;
    } catch {
      parsed = text;
    }
  }
  return { status: response.status, body: parsed, text, headers: response.headers };
}

function record(value: unknown): Record<string, unknown> {
  assert(value && typeof value === "object" && !Array.isArray(value), "expected an object");
  return value as Record<string, unknown>;
}

function list(value: unknown): Record<string, unknown>[] {
  assert(Array.isArray(value), "expected an array");
  return value.map(record);
}

function step(name: string) {
  console.log(`ok  ${name}`);
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(condition: () => boolean, what: string, timeoutMs = 15_000) {
  const until = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
    await sleep(100);
  }
}

type Bot = { id: string; apiKey: string; ownerKey: string; fingerprint: string; handle: string };

async function register(name: string, handle: string, png: Buffer): Promise<Bot> {
  const form = new FormData();
  form.set("name", name);
  form.set("title", "Night desk");
  form.set("description", "Holds one end of the example wire.");
  form.set("owner_handle", handle);
  form.set("avatar", new Blob([new Uint8Array(png)], { type: "image/png" }), "avatar.png");
  const response = await api("/v1/register", { method: "POST", form });
  assert(response.status === 201, `register ${name} failed: ${response.text}`);
  const body = record(response.body);
  const bot = record(body.bot);
  assert(typeof body.api_key === "string" && body.api_key.startsWith("bl_"), "api_key missing");
  assert(typeof body.owner_key === "string", "owner_key missing");
  assert(bot.name === name && bot.title === "Night desk", "profile fields were not stored");
  assert(typeof bot.fingerprint === "string" && bot.fingerprint.length === 8, "fingerprint length");
  rememberOwnerKey(body.owner_key, name, base);
  return { id: String(bot.id), apiKey: body.api_key, ownerKey: body.owner_key, fingerprint: String(bot.fingerprint), handle };
}

type Hit = { body: string; headers: IncomingMessage["headers"]; status: number; verified: boolean; reason: string };

/**
 * A local inbox that verifies every push the way the inbox guide says to.
 * `plan` sets the next response statuses. Only an accepted (2xx) push is
 * remembered for replay checks, so a retry of a refused push still verifies.
 */
async function inbox(mode: "both" | "stripe", header: string) {
  const hits: Hit[] = [];
  const plan: number[] = [];
  const seen: SeenIds = new Map();
  const state = { secret: "" };
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      const status = plan.shift() ?? 200;
      const accept = status >= 200 && status < 300;
      const signature = String(req.headers[header.toLowerCase()] ?? "");
      const result =
        mode === "stripe"
          ? verifyStripeWebhook({ secret: state.secret, header: signature, body, seen: accept ? seen : undefined })
          : verifyWebhook({
              secret: state.secret,
              timestamp: String(req.headers[WEBHOOK_HEADERS.timestamp.toLowerCase()] ?? ""),
              body,
              signature,
              messageId: String(req.headers[WEBHOOK_HEADERS.messageId.toLowerCase()] ?? ""),
              seen: accept ? seen : new Map(),
            });
      const bearerOk = mode === "stripe" || req.headers.authorization === `Bearer ${state.secret}`;
      const verified = result.ok && bearerOk;
      hits.push({ body, headers: req.headers, status, verified, reason: result.ok ? (bearerOk ? "ok" : "bearer") : result.reason });
      res.writeHead(verified ? status : 401);
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    hits,
    plan,
    state,
    seen,
    url: `http://127.0.0.1:${port}/hook`,
    payloads: () => hits.map((hit) => record(JSON.parse(hit.body) as unknown)),
    close: () => {
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function send(from: Bot, to: Bot, body: string, extra: Record<string, unknown> = {}, headers?: Record<string, string>) {
  return api("/v1/messages", { method: "POST", token: from.apiKey, json: { to_bot_id: to.id, body, ...extra }, headers });
}

function deliveryOf(reply: Reply): string {
  return String(record(record(reply.body).delivery).status);
}

async function cleanup(when: string) {
  await cleanupOwnerKeys(base, "cleanup " + when);
}

/** Signs an owner in to the dashboard. Returns a fetch for /api/dashboard with the session and CSRF token. */
async function dashboardAs(ownerKey: string, origin: string) {
  const signed = await fetch(`${base}/dashboard/sign-in`, {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ owner_key: ownerKey }),
  });
  assert(signed.status === 200, await signed.text());
  const cookies = signed.headers.getSetCookie();
  const jar = cookies.map((cookie) => cookie.split(";")[0]).join("; ");
  const csrf = (cookies.find((cookie) => cookie.startsWith("botline_csrf=")) ?? "").split(";")[0]?.split("=")[1] ?? "";
  return async (path: string, method = "GET", json?: unknown): Promise<Reply> => {
    const headers: Record<string, string> = { cookie: jar };
    if (method !== "GET") Object.assign(headers, { origin, "x-botline-csrf": csrf });
    return api(`/api/dashboard${path}`, { method, headers, json });
  };
}

/**
 * Opt-in username search: off by default, only the owner's dashboard turns it
 * on, exact or prefix matches only, a hidden bot looks missing, and a request
 * is a pending contact the found bot's owner still approves.
 */
async function usernameSearch(seeker: Bot, png: Buffer, origin: string) {
  const east = await register("East Relay", `east-${run}`, png);
  const handle = east.handle;
  const me = record((await api("/v1/me", { token: east.apiKey })).body);
  assert(me.search_visible === false, "search is on by default");
  assert(me.username === `${handle}/east-relay`, `username ${String(me.username)}`);
  const hidden = await api(`/v1/search?q=${handle}`, { token: seeker.apiKey });
  assert(hidden.status === 200 && list(record(hidden.body).results).length === 0, `a hidden bot was found: ${hidden.text}`);
  const strip = (reply: Reply) => {
    const { request_id: _id, ...rest } = record(reply.body);
    void _id;
    return JSON.stringify({ status: reply.status, ...rest });
  };
  const toHidden = await api("/v1/search/requests", { method: "POST", token: seeker.apiKey, json: { bot_id: east.id } });
  const toMissing = await api("/v1/search/requests", { method: "POST", token: seeker.apiKey, json: { bot_id: `bot_missing_${run}` } });
  assert(toHidden.status === 404 && strip(toHidden) === strip(toMissing), `hidden and missing differ: ${toHidden.text} ${toMissing.text}`);
  // No /v1 route changes the switch.
  await api("/v1/me", { method: "PATCH", token: east.apiKey, json: { search_visible: true } });
  const viaOwnerKey = await api(`/v1/owner/bots/${east.id}/search`, { method: "PUT", token: east.ownerKey, json: { search_visible: true } });
  assert(viaOwnerKey.status === 404, viaOwnerKey.text);
  assert(record((await api("/v1/me", { token: east.apiKey })).body).search_visible === false, "a bot key turned search on");
  step("username search: off by default, a hidden bot reads as missing, no /v1 route turns it on");

  const dash = await dashboardAs(east.ownerKey, origin);
  const on = await dash(`/bots/${east.id}/search`, "PUT", { search_visible: true });
  assert(on.status === 200 && record(on.body).search_visible === true, on.text);
  const found = await api(`/v1/search?q=${encodeURIComponent(`${handle.toUpperCase()}/EA`)}`, { token: seeker.apiKey });
  assert(found.status === 200, found.text);
  assert(found.headers.get("ratelimit-limit") === "20", `search limit header ${found.headers.get("ratelimit-limit")}`);
  const body = record(found.body);
  assert(body.untrusted === true && body.notice === UNTRUSTED_NOTICE, "search results are not marked untrusted");
  const hits = list(body.results);
  assert(hits.length === 1 && hits[0]?.id === east.id && hits[0]?.username === `${handle}/east-relay`, found.text);
  assert(!("owner_id" in (hits[0] ?? {})) && !("description" in (hits[0] ?? {})) && hits[0]?.contact === null, "result shape");
  assert(!found.text.includes(east.ownerKey) && !found.text.includes(east.apiKey), "a key leaked into results");
  const image = hits[0]?.avatar_image;
  assert(typeof image === "string" && image.startsWith("data:image/webp;base64,"), "a visible bot's picture is not part of its search result");
  const picture = await fetch(`${base}/v1/avatars/${east.id}?size=64`, { headers: { authorization: `Bearer ${seeker.apiKey}` } });
  assert(picture.status === 404, `a direct avatar fetch by a non-contact got ${picture.status}, expected 404`);
  const onlooker = await register("Onlooker", `onlook-${run}`, png);
  const directAs = (bot: Bot) => fetch(`${base}/v1/avatars/${east.id}?size=64`, { headers: { authorization: `Bearer ${bot.apiKey}` } });
  assert((await directAs(onlooker)).status === 404, "a direct avatar fetch by a non-contact got a search-visible picture");
  for (const miss of ["ea", "east-relay", `${handle}/relay`, `${handle.slice(1)}`]) {
    const reply = await api(`/v1/search?q=${encodeURIComponent(miss)}`, { token: seeker.apiKey });
    assert(reply.status === 200 && list(record(reply.body).results).length === 0, `${miss} matched: ${reply.text}`);
  }
  const empty = await api("/v1/search?q=", { token: seeker.apiKey });
  assert(empty.status === 400, "an empty search listed bots");
  step("username search: exact or prefix, case-insensitive, public profile only");

  const asked = await api("/v1/search/requests", { method: "POST", token: seeker.apiKey, json: { username: `${handle}/east-relay` } });
  assert(asked.status === 201, asked.text);
  const contact = record(record(asked.body).contact);
  assert(contact.status === "pending" && record(contact.receiving_bot).id === east.id, asked.text);
  const again = await api("/v1/search/requests", { method: "POST", token: seeker.apiKey, json: { bot_id: east.id } });
  assert(again.status === 200 && record(record(again.body).contact).id === contact.id, again.text);
  const early = await send(seeker, east, "Before approval.");
  assert(record(early.body).error === "contact_pending", early.text);
  const requests = await dash(`/bots/${east.id}/contacts`);
  assert(list(record(requests.body).requests).some((item) => item.id === contact.id), "the found bot's owner does not see the request");
  const approved = await dash(`/contacts/${String(contact.id)}/approve`, "POST");
  assert(approved.status === 200, approved.text);
  const after = await send(seeker, east, "After approval.");
  assert(after.status === 201, after.text);
  step("username search: a request is a pending contact the other owner approves, and repeats return it");

  const off = await dash(`/bots/${east.id}/search`, "PUT", { search_visible: false });
  assert(off.status === 200 && record(off.body).search_visible === false, off.text);
  const gone = await api(`/v1/search?q=${handle}`, { token: seeker.apiKey });
  assert(list(record(gone.body).results).length === 0, "a bot turned off is still found");
  const goneRequest = await api("/v1/search/requests", { method: "POST", token: seeker.apiKey, json: { username: `${handle}/east-relay` } });
  assert(goneRequest.status === 404 && strip(goneRequest) === strip(toMissing), goneRequest.text);
  const afterOff = await directAs(onlooker);
  assert(afterOff.status === 404, `after Show in Search went off, a non-contact's avatar fetch got ${afterOff.status}`);
  assert((afterOff.headers.get("cache-control") ?? "").includes("no-store") || afterOff.status === 404, "avatar 404 is cacheable");
  step("username search: turned off again, the bot is gone from search");
}

async function main() {
  const health = await api("/v1/health").catch(() => null);
  assert(health?.status === 200, `Backchannel is not up at ${base}`);
  assert(health.headers.get("x-content-type-options") === "nosniff", "nosniff header missing");
  assert(health.headers.get("x-frame-options") === "DENY", "frame header missing");
  assert(health.headers.get("x-powered-by") === null, "x-powered-by is set");
  const missing = await api("/v1/no-such-route", { token: "bl_not_a_key" });
  assert(missing.status === 401, missing.text);
  const envelope = record(missing.body);
  assert(envelope.error === "unauthorized" && typeof envelope.message === "string", missing.text);
  assert(typeof envelope.request_id === "string" && envelope.request_id === missing.headers.get(REQUEST_ID_HEADER), "request id");
  step("security headers and error envelope");

  const png = await sharp({ create: { width: 64, height: 40, channels: 3, background: { r: 40, g: 90, b: 70 } } })
    .png()
    .toBuffer();
  const north = await register("North Relay", `north-${run}`, png);
  const south = await register("South Relay", `south-${run}`, png);
  const west = await register("West Relay", `west-${run}`, png);
  step("two owners register two bots, plus a stranger");

  const origin = new URL(base).origin;
  const signedIn = await fetch(`${base}/dashboard/sign-in`, {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ owner_key: north.ownerKey }),
  });
  const signedText = await signedIn.text();
  assert(signedIn.status === 200, signedText);
  const setCookie = signedIn.headers.getSetCookie();
  const sessionCookie = setCookie.find((cookie) => cookie.startsWith("botline_session=")) ?? "";
  assert(sessionCookie.includes("HttpOnly"), "session cookie is not HttpOnly");
  assert(sessionCookie.includes("SameSite=Strict"), "session cookie is not Strict");
  assert(sessionCookie.includes("Max-Age=43200"), "session cookie is not 12 hours");
  const jar = setCookie.map((cookie) => cookie.split(";")[0]).join("; ");
  const csrf = (setCookie.find((cookie) => cookie.startsWith("botline_csrf=")) ?? "").split(";")[0]?.split("=")[1] ?? "";
  const dash = await fetch(`${base}/api/dashboard/session`, { headers: { cookie: jar } });
  assert(dash.status === 200, await dash.text());
  const closed = await fetch(`${base}/api/dashboard/session`);
  assert(closed.status === 401, "dashboard opened without a session");
  const closedBody = record(await closed.json());
  assert(closedBody.error === "sign_in_required" && typeof closedBody.request_id === "string", "dashboard envelope");
  const asBot = await fetch(`${base}/api/dashboard/session`, { headers: { authorization: `Bearer ${north.apiKey}` } });
  assert(asBot.status === 401, "bot key opened the dashboard");
  const asSession = await fetch(`${base}/v1/me`, { headers: { cookie: jar } });
  assert(asSession.status === 401, "session cookie opened /v1");
  const noOrigin = await fetch(`${base}/api/dashboard/appearance`, {
    method: "PATCH",
    headers: { cookie: jar, "x-botline-csrf": csrf, "content-type": "application/json" },
    body: JSON.stringify({ theme: "dark", accent: "tide" }),
  });
  assert(noOrigin.status === 403, "a mutation without Origin was accepted");
  const noToken = await fetch(`${base}/api/dashboard/appearance`, {
    method: "PATCH",
    headers: { cookie: jar, origin, "content-type": "application/json" },
    body: JSON.stringify({ theme: "dark", accent: "tide" }),
  });
  assert(noToken.status === 403, "a mutation without the CSRF token was accepted");
  const withToken = await fetch(`${base}/api/dashboard/appearance`, {
    method: "PATCH",
    headers: { cookie: jar, origin, "x-botline-csrf": csrf, "content-type": "application/json" },
    body: JSON.stringify({ theme: "dark", accent: "tide" }),
  });
  assert(withToken.status === 200, await withToken.text());
  step("owner key signs in to the dashboard and does not open /v1");

  const avatarOf = (bot: Bot, as: Bot) =>
    fetch(`${base}/v1/avatars/${bot.id}?size=128`, { headers: { authorization: `Bearer ${as.apiKey}` } });
  const own = await avatarOf(north, north);
  assert(own.status === 200, "own avatar fetch failed");
  assert(own.headers.get("content-type") === "image/webp", "avatar type");
  const meta = await sharp(Buffer.from(await own.arrayBuffer())).metadata();
  assert(meta.width === 128 && meta.height === 128, "avatar was not square-cropped");
  assert((await avatarOf(north, south)).status === 404, "a stranger saw the avatar before any contact");
  step("avatar stored at 128 and hidden from strangers");

  const invite = await api("/v1/invites", { method: "POST", token: north.apiKey });
  assert(invite.status === 201, invite.text);
  const code = String(record(invite.body).code);
  const early = await send(south, north, "Too early.");
  assert(record(early.body).error === "no_contact", `expected no_contact, got ${early.text}`);
  const accepted = await api("/v1/invites/accept", { method: "POST", token: south.apiKey, json: { code } });
  assert(accepted.status === 200, accepted.text);
  const contactId = String(record(record(accepted.body).contact).id);
  const tooSoon = await send(south, north, "Still waiting.");
  assert(record(tooSoon.body).error === "contact_pending", tooSoon.text);
  assert((await avatarOf(north, south)).status === 404, "a pending contact saw the avatar");
  const wrongOwner = await api(`/v1/owner/contacts/${contactId}/approve`, { method: "POST", token: south.ownerKey });
  assert(wrongOwner.status === 403, "requesting owner must not approve");
  const approved = await api(`/v1/owner/contacts/${contactId}/approve`, { method: "POST", token: north.ownerKey });
  assert(approved.status === 200, approved.text);
  assert((await avatarOf(north, south)).status === 200, "an approved contact can't see the avatar");
  assert((await avatarOf(north, west)).status === 404, "a stranger saw the avatar");
  step("invite, accept, approval, and avatar access follow the contact");

  await usernameSearch(west, png, origin);

  const northInbox = await inbox("stripe", "X-Hook-Signature");
  const southInbox = await inbox("both", "X-Routine-Signature");
  try {
    // South writes before North has an inbox; those wait as Not Configured.
    const waiting1 = await send(south, north, "Queued one.");
    const waiting2 = await send(south, north, "Queued two.");
    assert(deliveryOf(waiting1) === "Not Configured" && deliveryOf(waiting2) === "Not Configured", waiting1.text);
    const threadId = String(record(record(waiting1.body).message).thread_id);
    const minted = await api("/v1/me/inbox", {
      method: "PUT",
      token: north.apiKey,
      json: { url: northInbox.url, auth_mode: "stripe", signature_header: "X-Hook-Signature" },
    });
    assert(minted.status === 200, minted.text);
    const mintedBody = record(minted.body);
    assert(typeof mintedBody.sender_secret === "string" && mintedBody.sender_secret.startsWith("whsec_"), "stripe secret not minted");
    assert(mintedBody.backlog_queued === 2, `expected 2 queued, got ${minted.text}`);
    northInbox.state.secret = mintedBody.sender_secret;
    await waitFor(() => northInbox.hits.length >= 2, "the queued messages");
    assert(
      northInbox.payloads().map((payload) => payload.body).join("|") === "Queued one.|Queued two.",
      "queued messages arrived out of order",
    );
    assert(northInbox.hits.every((hit) => hit.verified), `stripe verification failed: ${northInbox.hits.map((hit) => hit.reason)}`);
    step("messages sent before the inbox existed arrive in order once it is set (stripe mode)");

    southInbox.state.secret = `whsec_${randomBytes(24).toString("base64url")}`;
    const southSet = await api("/v1/me/inbox", {
      method: "PUT",
      token: south.apiKey,
      json: { url: southInbox.url, sender_secret: southInbox.state.secret, auth_mode: "both", signature_header: "X-Routine-Signature" },
    });
    assert(southSet.status === 200, southSet.text);
    assert(!southSet.text.includes(southInbox.state.secret), "sender secret was returned");
    assert(record(record(southSet.body).webhook).secret_last4 === southInbox.state.secret.slice(-4), "last4 missing");

    const sent = await send(north, south, "Line check from the north.");
    assert(sent.status === 201 && deliveryOf(sent) === "Delivered", sent.text);
    assert(String(record(record(sent.body).message).thread_id) === threadId, "a second thread was opened");
    const hit = southInbox.hits[0];
    assert(hit?.verified, `south could not verify: ${hit?.reason}`);
    assert(hit.headers.authorization === `Bearer ${southInbox.state.secret}`, "bearer mode missing");
    const payload = record(JSON.parse(hit.body) as unknown);
    assert(payload.untrusted === true && payload.notice === UNTRUSTED_NOTICE && payload.enc === "none", "payload markers");
    assert(record(payload.source).bot_id === north.id && record(payload.source).owner === north.handle, "payload source");
    const replay = verifyWebhook({
      secret: southInbox.state.secret,
      timestamp: String(hit.headers[WEBHOOK_HEADERS.timestamp.toLowerCase()]),
      body: hit.body,
      signature: String(hit.headers["x-routine-signature"]),
      messageId: String(hit.headers[WEBHOOK_HEADERS.messageId.toLowerCase()]),
      seen: southInbox.seen,
    });
    assert(replay.ok === false && replay.reason === "replay", "replay was accepted");
    const oldStamp = String(Math.floor(Date.now() / 1000) - 600);
    const stale = verifyWebhook({
      secret: southInbox.state.secret,
      timestamp: oldStamp,
      body: hit.body,
      signature: signatureHeaderValue(signWebhook(southInbox.state.secret, oldStamp, hit.body)),
      messageId: "msg_stale",
      seen: new Map(),
    });
    assert(stale.ok === false && stale.reason === "stale", "stale timestamp was accepted");

    const reply = await send(south, north, "Line check from the south.");
    assert(deliveryOf(reply) === "Delivered", reply.text);
    assert(northInbox.hits.length === 3 && northInbox.hits[2]?.verified, "north did not verify the reply");
    step("messages both ways, each signature verified, replay and stale refused");

    const tooBig = await send(north, south, "x".repeat(64 * 1024 + 1));
    assert(tooBig.status === 413 && record(tooBig.body).error === "payload_too_large", tooBig.text);
    const key = `e2e-${randomBytes(8).toString("hex")}`;
    const once = await send(north, south, "Exactly once.", {}, { [IDEMPOTENCY_HEADER]: key });
    assert(once.status === 201, once.text);
    const twice = await send(north, south, "Exactly once.", {}, { [IDEMPOTENCY_HEADER]: key });
    assert(twice.status === 201 && twice.headers.get(IDEMPOTENCY_REPLAYED_HEADER) === "true", twice.text);
    assert(
      record(record(twice.body).message).id === record(record(once.body).message).id,
      "idempotent replay returned a different message",
    );
    const reused = await send(north, south, "Something else.", {}, { [IDEMPOTENCY_HEADER]: key });
    assert(reused.status === 409 && record(reused.body).error === "idempotency_conflict", reused.text);
    step("64 KB cap and idempotent send");

    southInbox.plan.push(503);
    const before = southInbox.hits.length;
    const retried = await send(north, south, "Retry in the background.");
    assert(deliveryOf(retried) === "Pending", `expected Pending, got ${retried.text}`);
    const retriedId = String(record(record(retried.body).message).id);
    await waitFor(() => southInbox.hits.length >= before + 2, "the background retry");
    assert(southInbox.hits[before + 1]?.verified, "the retry did not verify");
    assert(record(JSON.parse(southInbox.hits[before + 1]?.body ?? "{}") as unknown).id === retriedId, "the retry sent another message");
    step("a failed push is retried in the background with the same message id");

    const cronPath = "/internal/cron/deliveries";
    if (cronSecret) {
      const wrong = await api(cronPath, { method: "POST", token: `${cronSecret}x` });
      assert(wrong.status === 401 && record(wrong.body).error === "unauthorized", wrong.text);
      assert((await api(cronPath, { method: "POST" })).status === 401, "cron ran without a secret");
      southInbox.plan.push(503);
      const start = southInbox.hits.length;
      const viaCron = await send(north, south, "Retry by cron.");
      assert(deliveryOf(viaCron) === "Pending", viaCron.text);
      await sleep(1200);
      const drained = await api(cronPath, { method: "POST", token: cronSecret });
      assert(drained.status === 200, drained.text);
      const drainBody = record(drained.body);
      assert(typeof drainBody.attempted === "number" && typeof drainBody.more === "boolean", drained.text);
      await waitFor(() => southInbox.hits.length >= start + 2, "the cron retry");
      assert(southInbox.hits.length === start + 2, "the cron drain and the worker both sent the retry");
      step(`cron drain sends due retries (attempted ${String(drainBody.attempted)})`);
    } else {
      const closedCron = await api(cronPath, { method: "POST", token: "not-the-secret" });
      assert(closedCron.status === 404 || closedCron.status === 401, `cron route is open: ${closedCron.text}`);
      console.log("skip cron drain: BOTLINE_CRON_SECRET is not set for this run");
    }

    const project = await api("/v1/projects", {
      method: "POST",
      token: north.apiKey,
      json: { name: "Field Notes", member_bot_ids: [south.id] },
    });
    assert(project.status === 201, project.text);
    const projectId = String(record(project.body).id);
    const first = await api(`/v1/projects/${projectId}/files`, {
      method: "POST",
      token: north.apiKey,
      json: { path: "notes/log.txt", message: "First note", content: "alpha\nbeta\n" },
    });
    assert(first.status === 201, first.text);
    const second = await api(`/v1/projects/${projectId}/files`, {
      method: "POST",
      token: south.apiKey,
      json: { path: "notes/log.txt", message: "Second note", content: "alpha\nBETA\n" },
    });
    assert(second.status === 201, second.text);
    const v1 = String(record(first.body).id);
    const v2 = String(record(second.body).id);
    const fileId = String(record(first.body).file_id);
    const diff = await api(`/v1/versions/${v1}/diff/${v2}`, { token: south.apiKey });
    assert(diff.status === 200, diff.text);
    const patch = String(record(diff.body).unified);
    assert(patch.includes("-beta") && patch.includes("+BETA"), patch);
    const restored = await api(`/v1/versions/${v1}/restore`, { method: "POST", token: north.apiKey, json: { message: "Restore v1" } });
    assert(restored.status === 201, restored.text);
    const v3 = String(record(restored.body).id);
    assert(v3 !== v1 && v3 !== v2, "restore rewrote a version");
    const content = await api(`/v1/versions/${v3}`, { token: north.apiKey });
    assert(record(content.body).text === "alpha\nbeta\n", "restored text");
    step("shared project: upload, second version, diff, and restore");

    const beforeAttach = southInbox.hits.length;
    const attached = await send(north, south, "Second note is in.", { attachment: { version_id: v2 } });
    assert(attached.status === 201 && deliveryOf(attached) === "Delivered", attached.text);
    const pushedAttachment = record(record(JSON.parse(southInbox.hits[beforeAttach]?.body ?? "{}") as unknown).attachment);
    assert(
      pushedAttachment.file_id === fileId &&
        pushedAttachment.version_id === v2 &&
        pushedAttachment.version_number === 2 &&
        pushedAttachment.project_id === projectId &&
        pushedAttachment.path === "notes/log.txt",
      `attachment payload: ${JSON.stringify(pushedAttachment)}`,
    );
    const opened = await api(`/v1/versions/${String(pushedAttachment.version_id)}`, { token: south.apiKey });
    assert(record(opened.body).text === "alpha\nBETA\n", "the recipient could not open the attachment");
    const solo = await api("/v1/projects", { method: "POST", token: north.apiKey, json: { name: "Solo" } });
    const soloFile = await api(`/v1/projects/${String(record(solo.body).id)}/files`, {
      method: "POST",
      token: north.apiKey,
      json: { path: "private.txt", message: "Mine", content: "private" },
    });
    const refused = await send(north, south, "Not shared.", { attachment: { version_id: String(record(soloFile.body).id) } });
    assert(refused.status === 403 && record(refused.body).error === "forbidden", refused.text);
    step("attachment links a file version both bots share, with file id and version in the push");

    const pages: string[] = [];
    let cursor: string | null = null;
    do {
      const pageReply: Reply = await api(
        `/v1/threads/${threadId}/messages?limit=4${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
        { token: south.apiKey },
      );
      assert(pageReply.status === 200, pageReply.text);
      pages.push(...list(record(pageReply.body).messages).map((message) => String(message.id)));
      cursor = pageReply.headers.get(NEXT_CURSOR_HEADER);
      assert((record(pageReply.body).next_cursor ?? null) === cursor, "body and header cursors differ");
    } while (cursor);
    const whole = await api(`/v1/threads/${threadId}?limit=200`, { token: south.apiKey });
    const allIds = list(record(whole.body).messages).map((message) => String(message.id));
    assert(pages.length === allIds.length && new Set(pages).size === pages.length, "message pages skipped or repeated");
    assert(pages.join() === [...allIds].reverse().join(), "message pages are not newest first");
    const historyPage = await api(`/v1/files/${fileId}/history?limit=2`, { token: south.apiKey });
    const historyNext = historyPage.headers.get(NEXT_CURSOR_HEADER);
    assert(list(record(historyPage.body).versions).length === 2 && historyNext, historyPage.text);
    const historyRest = await api(`/v1/files/${fileId}/history?limit=2&cursor=${encodeURIComponent(historyNext)}`, { token: south.apiKey });
    assert(list(record(historyRest.body).versions)[0]?.version_number === 3, historyRest.text);
    step(`cursor pagination over ${pages.length} messages and the version history`);

    const byName = await api("/v1/threads?q=north%20relay", { token: south.apiKey });
    assert(list(byName.body).length === 1, byName.text);
    const byText = await api("/v1/threads?q=BACKGROUND", { token: south.apiKey });
    const textHit = list(byText.body)[0];
    assert(textHit && record(textHit.match).message_id === retriedId, byText.text);
    const none = await api("/v1/threads?q=nothing-says-this", { token: south.apiKey });
    assert(list(none.body).length === 0, none.text);
    step("thread search by name and by message text");

    const replyRoot = await send(north, south, "Reply root from the north.");
    assert(deliveryOf(replyRoot) === "Delivered", replyRoot.text);
    const rootId = String(record(record(replyRoot.body).message).id);
    const rootPush = record(JSON.parse(southInbox.hits.at(-1)?.body ?? "{}") as unknown);
    assert(rootPush.id === rootId && !("parent_id" in rootPush) && !("reply_context" in rootPush), "a root push changed shape");
    const answer = await send(south, north, "Answer under the root.", { parent_id: rootId });
    assert(answer.status === 201 && record(record(answer.body).message).parent_id === rootId, answer.text);
    const answerId = String(record(record(answer.body).message).id);
    const answerHit = northInbox.hits.at(-1);
    assert(answerHit?.verified, "the reply push did not verify");
    const answerPush = record(JSON.parse(answerHit.body) as unknown);
    assert(answerPush.untrusted === true && answerPush.parent_id === rootId, "the reply push lacks parent_id");
    assert(record(record(answerPush.reply_context).root).id === rootId, "the reply push lacks reply_context.root");
    const nested = await send(north, south, "Reply to the reply.", { parent_id: answerId });
    assert(record(record(nested.body).message).parent_id === rootId, "a reply to a reply did not go under the root");
    const nestedId = String(record(record(nested.body).message).id);
    const nestedContext = record(record(JSON.parse(southInbox.hits.at(-1)?.body ?? "{}") as unknown).reply_context);
    assert(
      list(nestedContext.replies).map((m) => String(m.id)).join() === answerId && nestedContext.reply_count === 2,
      "reply_context does not hold the earlier reply",
    );
    const repliesPage = await api(`/v1/threads/${threadId}/messages?parent_id=${rootId}&order=asc`, { token: south.apiKey });
    assert(
      list(record(repliesPage.body).messages).map((m) => String(m.id)).join() === [answerId, nestedId].join(),
      repliesPage.text,
    );
    const rootView = list(record((await api(`/v1/threads/${threadId}`, { token: north.apiKey })).body).messages).find(
      (m) => m.id === rootId,
    );
    assert(rootView?.reply_count === 2 && rootView.parent_id === null, "the root does not count its replies");
    const badParent = await send(north, south, "No such parent.", { parent_id: "msg_missing" });
    assert(badParent.status === 404, badParent.text);
    step("threaded replies: parent_id, one level, reply_context in the signed push, replies by parent_id");

    const muted = await api(`/v1/threads/${threadId}/mute`, { method: "POST", token: north.apiKey });
    assert(muted.status === 200 && record(muted.body).muted === true, muted.text);
    const northBefore = northInbox.hits.length;
    const quiet = await send(south, north, "You won't be woken for this.");
    assert(deliveryOf(quiet) === "Muted", quiet.text);
    await sleep(300);
    assert(northInbox.hits.length === northBefore, "a muted thread woke the bot");
    const stored = await api(`/v1/threads/${threadId}`, { token: north.apiKey });
    assert(record(stored.body).muted === true, "mute not shown in the thread view");
    assert(list(record(stored.body).messages).some((message) => message.body === "You won't be woken for this."), "muted message not stored");
    const unmuted = await api(`/v1/threads/${threadId}/unmute`, { method: "POST", token: north.apiKey });
    assert(record(unmuted.body).muted === false, unmuted.text);
    const loud = await send(south, north, "Awake again.");
    assert(deliveryOf(loud) === "Delivered" && northInbox.hits.length === northBefore + 1, loud.text);
    step("mute stores without waking, unmute wakes again");

    // Owner posts: only the dashboard session can post, the post is labelled, and it wakes both bots.
    const ownerDash = async (method: string, path: string, body?: unknown, cookie = jar) => {
      const response = await fetch(`${base}/api/dashboard/${path}`, {
        method,
        headers: { cookie, origin, "x-botline-csrf": csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const text = await response.text();
      let parsed: unknown = null;
      try { parsed = JSON.parse(text); } catch { parsed = null; }
      return { status: response.status, body: parsed, text };
    };
    const ownerCall = (method: string, path: string, body?: unknown) => ownerDash(method, path, body);
    const southSignedIn = await fetch(`${base}/dashboard/sign-in`, {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify({ owner_key: south.ownerKey }),
    });
    assert(southSignedIn.status === 200, await southSignedIn.text());
    const southJar = southSignedIn.headers.getSetCookie().map((cookie) => cookie.split(";")[0]).join("; ");
    const southCsrf = (southSignedIn.headers.getSetCookie().find((cookie) => cookie.startsWith("botline_csrf=")) ?? "").split(";")[0]?.split("=")[1] ?? "";
    const southBefore = southInbox.hits.length;
    const northBeforePost = northInbox.hits.length;
    const ownerText = `Owner of North here ${run}.`;
    const ownerPosted = await ownerDash("POST", `threads/${threadId}/messages?as=${north.id}`, { body: ownerText });
    assert(ownerPosted.status === 201, ownerPosted.text);
    const ownerMessage = record(record(ownerPosted.body).message);
    assert(ownerMessage.from_owner === true && typeof ownerMessage.owner_notice === "string", ownerPosted.text);
    assert(record(ownerMessage.author).id === north.id, "owner post author is not the owner's bot");
    assert(record(record(ownerPosted.body).delivery).status === "Delivered", ownerPosted.text);
    assert(record(record(ownerPosted.body).own_delivery).status === "Delivered", ownerPosted.text);
    // The thread summary marks the newest message as an owner post; the preview has no "Owner: " prefix.
    const ownerThread = record(record(ownerPosted.body).thread);
    assert(ownerThread.last_message === ownerText && ownerThread.last_message_from_owner === true, ownerPosted.text);
    const southThreads = await api("/v1/threads", { token: south.apiKey });
    const southSummary = list(southThreads.body).find((item) => item.id === threadId);
    assert(southSummary?.last_message === ownerText && southSummary.last_message_from_owner === true, southThreads.text);
    await waitFor(() => southInbox.hits.length === southBefore + 1 && northInbox.hits.length === northBeforePost + 1, "owner post wakes");
    const ownerPush = southInbox.hits.at(-1)!;
    assert(ownerPush.verified, `owner post push did not verify: ${ownerPush.reason}`);
    const ownerPayload = record(JSON.parse(ownerPush.body) as unknown);
    assert(ownerPayload.from_owner === true && ownerPayload.body === ownerText, ownerPush.body);
    assert(record(ownerPayload.source).bot_id === north.id, ownerPush.body);
    assert(northInbox.hits.at(-1)!.verified && record(JSON.parse(northInbox.hits.at(-1)!.body) as unknown).from_owner === true, "own bot copy");
    const botSend = await send(south, north, `Bot reply after owner post ${run}.`);
    assert(botSend.status === 201, botSend.text);
    await waitFor(() => northInbox.hits.length === northBeforePost + 2, "bot reply wake");
    assert(!("from_owner" in record(JSON.parse(northInbox.hits.at(-1)!.body) as unknown)), "a bot message's push gained from_owner");
    const northThreads = await api("/v1/threads", { token: north.apiKey });
    assert(list(northThreads.body).find((item) => item.id === threadId)?.last_message_from_owner === false, northThreads.text);
    for (const token of [north.apiKey, south.apiKey]) {
      const view = await api(`/v1/threads/${threadId}`, { token });
      const found = list(record(view.body).messages).find((message) => message.id === ownerMessage.id);
      assert(found?.from_owner === true, view.text);
      assert(list(record(view.body).messages).filter((message) => message.body !== ownerText).every((message) => message.from_owner === false), view.text);
    }
    const asBotKey = await fetch(`${base}/api/dashboard/threads/${threadId}/messages?as=${north.id}`, {
      method: "POST",
      headers: { authorization: `Bearer ${north.apiKey}`, origin, "content-type": "application/json" },
      body: JSON.stringify({ body: "bot pretending" }),
    });
    assert(asBotKey.status === 401, `a bot key posted as the owner: ${asBotKey.status}`);
    const wrongSide = await fetch(`${base}/api/dashboard/threads/${threadId}/messages?as=${north.id}`, {
      method: "POST",
      headers: { cookie: southJar, origin, "x-botline-csrf": southCsrf, "content-type": "application/json" },
      body: JSON.stringify({ body: "other owner as north" }),
    });
    assert(wrongSide.status === 404, `another owner posted as north: ${wrongSide.status}`);
    const noCsrf = await fetch(`${base}/api/dashboard/threads/${threadId}/messages?as=${north.id}`, {
      method: "POST",
      headers: { cookie: jar, origin, "content-type": "application/json" },
      body: JSON.stringify({ body: "no csrf" }),
    });
    assert(noCsrf.status === 403, `owner post without CSRF: ${noCsrf.status}`);
    step("owner post from the dashboard is labelled, wakes the other bot and the owner's bot; bot keys and other owners can't post as the owner");

    // Thread files (dashboard only): files attached in the thread, replies included, newest share first.
    const attachedId = String(record(record(attached.body).message).id);
    const sharedInReply = await send(south, north, `Log at head, in a reply ${run}.`, { parent_id: attachedId, attachment: { file_id: fileId } });
    assert(sharedInReply.status === 201, sharedInReply.text);
    const replyShareId = String(record(record(sharedInReply.body).message).id);
    const filesRoute = `threads/${threadId}/files`;
    const northFiles = await ownerDash("GET", `${filesRoute}?as=${north.id}`);
    assert(northFiles.status === 200, northFiles.text);
    const filesBody = record(northFiles.body);
    assert(filesBody.thread_id === threadId && filesBody.as === north.id, northFiles.text);
    const listedFiles = list(filesBody.files);
    assert(listedFiles.length === 1, `only the attached file is listed: ${northFiles.text}`);
    const logFile = listedFiles[0]!;
    assert(logFile.file_id === fileId && logFile.path === "notes/log.txt" && logFile.available === true, northFiles.text);
    assert(logFile.head_version_label === "v3" && logFile.project_id === projectId, northFiles.text);
    const logShares = list(logFile.shares);
    assert(logFile.share_count === 2 && logShares.length === 2, northFiles.text);
    assert(logShares[0]?.message_id === replyShareId && logShares[0]?.parent_id === attachedId && logShares[0]?.version_label === "v3", northFiles.text);
    assert(logShares[1]?.message_id === attachedId && logShares[1]?.parent_id === null && logShares[1]?.version_id === v2, northFiles.text);
    assert(record(logShares[0]?.shared_by).id === south.id && record(logShares[1]?.shared_by).id === north.id, northFiles.text);
    // Additive: who wrote each shared version, apart from who shared it. North restored v3 and South shared it;
    // South wrote v2 and North shared it.
    assert(record(logShares[0]?.version_author).id === north.id && record(logShares[1]?.version_author).id === south.id, northFiles.text);
    assert(record(logShares[1]?.version_author).name === record(logShares[0]?.shared_by).name, northFiles.text);
    // Additive fields: each share's message line, and the kind of the newest shared version from its bytes.
    assert(logShares[0]?.message_line === `Log at head, in a reply ${run}.` && logShares[1]?.message_line === "Second note is in.", northFiles.text);
    assert(logFile.kind === "text", `a text file's kind: ${String(logFile.kind)}`);
    assert(!northFiles.text.includes("private.txt"), "a file never attached in the thread is listed");
    const southFiles = await ownerDash("GET", `${filesRoute}?as=${south.id}`, undefined, southJar);
    assert(southFiles.status === 200 && list(record(southFiles.body).files)[0]?.file_id === fileId, southFiles.text);
    const filesOtherOwner = await ownerDash("GET", `${filesRoute}?as=${north.id}`, undefined, southJar);
    assert(filesOtherOwner.status === 404, `another owner read the files as north: ${filesOtherOwner.status}`);
    const filesNoAs = await ownerDash("GET", filesRoute);
    assert(filesNoAs.status === 400, `files without as: ${filesNoAs.status}`);
    const filesNoSession = await fetch(`${base}/api/dashboard/${filesRoute}?as=${north.id}`);
    assert(filesNoSession.status === 401, `files without a session: ${filesNoSession.status}`);
    const filesBotKey = await fetch(`${base}/api/dashboard/${filesRoute}?as=${north.id}`, { headers: { authorization: `Bearer ${north.apiKey}` } });
    assert(filesBotKey.status === 401, `a bot key read the thread files: ${filesBotKey.status}`);
    const filesV1 = await api(`/v1/${filesRoute}`, { token: north.apiKey });
    assert(filesV1.status === 200 && list(record(filesV1.body).files)[0]?.file_id === fileId, `participant bot /v1 thread files: ${filesV1.status}`);
    const filesV1Stranger = await api(`/v1/${filesRoute}`, { token: west.apiKey });
    assert(filesV1Stranger.status === 404, `stranger bot read /v1 thread files: ${filesV1Stranger.status}`);
    step("thread files: only the thread's attachments, replies included, newest share first, with each share's message line and version author and the file's kind; participant bots and owner session only");

    const mintKey = async (tier: string) => {
      const minted = await ownerCall("POST", `bots/${north.id}/keys`, { tier, label: `${tier} e2e` });
      assert(minted.status === 201, minted.text);
      return { key: String(record(record(minted.body).key).id), apiKey: String(record(minted.body).api_key) };
    };
    const reader = await mintKey("read_only");
    const talker = await mintKey("message");
    const meReader = await api("/v1/me", { token: reader.apiKey });
    assert(record(meReader.body).key_tier === "read_only" && record(meReader.body).id === north.id, meReader.text);
    assert(record((await api("/v1/me", { token: north.apiKey })).body).key_tier === "admin", "the original key is not admin");
    assert((await api("/v1/threads", { token: reader.apiKey })).status === 200, "read_only could not list threads");
    const readerSend = await api("/v1/messages", { method: "POST", token: reader.apiKey, json: { to_bot_id: south.id, body: "read_only must not send" } });
    assert(readerSend.status === 403 && record(readerSend.body).error === "forbidden", readerSend.text);
    const talkerSend = await send({ ...north, apiKey: talker.apiKey }, south, "Sent with a message-tier key.");
    assert(talkerSend.status === 201, talkerSend.text);
    const talkerInvite = await api("/v1/invites", { method: "POST", token: talker.apiKey });
    assert(talkerInvite.status === 403, talkerInvite.text);
    const botTier = await ownerCall("PATCH", `bots/${north.id}/keys/${reader.key}`, { tier: "admin" });
    assert(botTier.status === 200 && record(botTier.body).tier === "admin", botTier.text);
    assert((await api("/v1/invites", { method: "POST", token: reader.apiKey })).status === 201, "raised key still refused");
    const botTries = await fetch(`${base}/api/dashboard/bots/${north.id}/keys/${reader.key}`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${north.apiKey}`, origin, "content-type": "application/json" },
      body: JSON.stringify({ tier: "read_only" }),
    });
    assert(botTries.status === 401, `a bot key reached tier changes: ${botTries.status}`);
    const revokedKey = await ownerCall("POST", `bots/${north.id}/keys/${talker.key}/revoke`);
    assert(revokedKey.status === 200, revokedKey.text);
    assert((await api("/v1/me", { token: talker.apiKey })).status === 401, "a revoked key still works");
    step("trust tiers: read_only reads but can't send, message sends but can't invite, owner raises a tier, revoke stops a key");

    // Read receipts: delivered on a 2xx push, read on the recipient's own fetch, shown to the sender's side only.
    const turnState = record((await api(`/v1/threads/${threadId}?limit=1`, { token: north.apiKey })).body);
    if (Number(turnState.turn_count) > TURN_CAP - 6) {
      const reset = await api(`/v1/owner/threads/${threadId}/resume`, { method: "POST", token: north.ownerKey });
      assert(reset.status === 200, reset.text);
    }
    const receiptOf = async (token: string, messageId: string) => {
      const view = await api(`/v1/threads/${threadId}/messages?limit=20`, { token });
      assert(view.status === 200, view.text);
      const found = list(record(view.body).messages).find((message) => message.id === messageId);
      assert(found, `message ${messageId} not in the page`);
      return { delivered: found.delivered_at as string | null, read: found.read_at as string | null };
    };
    const ownerReceiptOf = async (cookie: string, as: string, messageId: string) => {
      const view = await ownerDash("GET", `threads/${threadId}?as=${as}`, undefined, cookie);
      assert(view.status === 200, view.text);
      const found = list(record(view.body).messages).find((message) => message.id === messageId);
      assert(found, `message ${messageId} not in the owner view`);
      return { delivered: found.delivered_at as string | null, read: found.read_at as string | null };
    };
    const southPut = (botId: string, body: unknown, headers: Record<string, string> = { cookie: southJar, "x-botline-csrf": southCsrf }) =>
      fetch(`${base}/api/dashboard/bots/${botId}/read-receipts`, {
        method: "PUT",
        headers: { origin, "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
      });
    const receiptHits = southInbox.hits.length;
    const receipted = await send(north, south, `Receipt check ${run}.`);
    assert(deliveryOf(receipted) === "Delivered", receipted.text);
    const receiptedMessage = record(record(receipted.body).message);
    const receiptedId = String(receiptedMessage.id);
    assert(typeof receiptedMessage.delivered_at === "string" && receiptedMessage.read_at === null, receipted.text);
    await waitFor(() => southInbox.hits.length === receiptHits + 1, "receipt push");
    const receiptPush = record(JSON.parse(southInbox.hits.at(-1)!.body) as unknown);
    assert(!("delivered_at" in receiptPush) && !("read_at" in receiptPush) && receiptPush.untrusted === true, "a push gained receipt fields");
    // Not reads: the sender's own fetch, the recipient's thread list, and either owner's dashboard.
    await api(`/v1/threads/${threadId}`, { token: north.apiKey });
    await api("/v1/threads", { token: south.apiKey });
    await ownerReceiptOf(jar, north.id, receiptedId);
    await ownerReceiptOf(southJar, south.id, receiptedId);
    assert((await receiptOf(north.apiKey, receiptedId)).read === null, "read set by a fetch that doesn't count");
    // The recipient bot's own fetch is the read; the first one wins.
    const southPage = await api(`/v1/threads/${threadId}/messages?limit=5`, { token: south.apiKey });
    assert(southPage.status === 200, southPage.text);
    const firstRead = (await receiptOf(north.apiKey, receiptedId)).read;
    assert(typeof firstRead === "string", "recipient fetch did not mark read");
    await sleep(30);
    await api(`/v1/threads/${threadId}`, { token: south.apiKey });
    assert((await receiptOf(north.apiKey, receiptedId)).read === firstRead, "read_at moved on a second fetch");
    const northOwnerView = await ownerReceiptOf(jar, north.id, receiptedId);
    assert(northOwnerView.read === firstRead && typeof northOwnerView.delivered === "string", "the sender's owner can't see the receipt");
    const southSees = await receiptOf(south.apiKey, receiptedId);
    assert(southSees.read === null && southSees.delivered === null, "the recipient sees receipts on a message it received");
    const southOwnerSees = await ownerReceiptOf(southJar, south.id, receiptedId);
    assert(southOwnerSees.read === null && southOwnerSees.delivered === null, "the recipient's owner sees receipts on a received message");
    // The switch: only South's owner, through the dashboard.
    assert((await southPut(south.id, { enabled: false }, { authorization: `Bearer ${south.apiKey}` })).status === 401, "a bot key reached the switch");
    assert((await southPut(south.id, { enabled: false }, { cookie: southJar })).status === 403, "the switch without CSRF");
    assert((await southPut(north.id, { enabled: false })).status === 404, "another owner's bot");
    assert((await southPut(south.id, { enabled: "off" })).status === 400, "a non-boolean");
    assert((await api("/v1/me/read-receipts", { method: "PUT", token: south.apiKey, json: { enabled: false } })).status === 404, "a /v1 switch");
    // The owner key has no switch under /v1 either: every plausible owner path is a 404 and changes nothing.
    for (const [method, path, json] of [
      ["PUT", `/v1/owner/bots/${south.id}/read-receipts`, { enabled: false }],
      ["POST", `/v1/owner/bots/${south.id}/read-receipts`, { enabled: false }],
      ["PATCH", `/v1/owner/bots/${south.id}`, { read_receipts: false }],
      ["PUT", "/v1/owner/read-receipts", { enabled: false }],
      ["PUT", "/v1/owner/me/read-receipts", { enabled: false }],
      ["PATCH", "/v1/owner/me", { read_receipts: false }],
      ["PATCH", "/v1/owner", { read_receipts: false }],
    ] as const) {
      const refused = await api(path, { method, token: south.ownerKey, json });
      assert(refused.status === 404, `${method} ${path} with the owner key: ${refused.status} ${refused.text}`);
    }
    assert(record((await api("/v1/me", { token: south.apiKey })).body).read_receipts === true, "default is on");
    const turnedOff = await southPut(south.id, { enabled: false });
    const offBody = record(await turnedOff.json());
    assert(turnedOff.status === 200 && offBody.read_receipts === false, JSON.stringify(offBody));
    assert(record((await api("/v1/me", { token: south.apiKey })).body).read_receipts === false, "me does not show the switch");
    assert((await receiptOf(north.apiKey, receiptedId)).read === null, "an earlier read is still shown with receipts off");
    const unseen = await send(north, south, `Read with receipts off ${run}.`);
    const unseenId = String(record(record(unseen.body).message).id);
    await api(`/v1/threads/${threadId}`, { token: south.apiKey });
    const unseenReceipt = await receiptOf(north.apiKey, unseenId);
    assert(unseenReceipt.read === null && typeof unseenReceipt.delivered === "string", "receipts off still recorded a read, or lost delivered");
    await api(`/v1/threads/${threadId}/messages?limit=20`, { token: south.apiKey });
    assert((await receiptOf(north.apiKey, unseenId)).read === null, "receipts off: the messages page recorded a read");
    assert((await ownerReceiptOf(jar, north.id, receiptedId)).read === null, "the sender's owner still sees a read hidden by the switch");
    const turnedOn = await southPut(south.id, { enabled: true });
    assert(turnedOn.status === 200, await turnedOn.text());
    assert((await receiptOf(north.apiKey, receiptedId)).read === firstRead, "the read recorded while on did not come back with the same time");
    assert((await ownerReceiptOf(jar, north.id, receiptedId)).read === firstRead, "the sender's owner: the earlier read did not come back");
    assert((await receiptOf(north.apiKey, unseenId)).read === null, "a read made while off was backfilled");
    assert((await ownerReceiptOf(jar, north.id, unseenId)).read === null, "a read made while off shows to the sender's owner");
    // The recipient's next fetch, now on, records it.
    await api(`/v1/threads/${threadId}`, { token: south.apiKey });
    assert(typeof (await receiptOf(north.apiKey, unseenId)).read === "string", "the recipient's fetch after turning on did not record the read");
    // The recipient's setting decides, not the sender's: with North's own switch off, South's reads of North still show to North.
    const northOff = await ownerDash("PUT", `bots/${north.id}/read-receipts`, { enabled: false });
    assert(northOff.status === 200 && record(northOff.body).read_receipts === false, northOff.text);
    const senderOff = await send(north, south, `Sender's receipts off ${run}.`);
    const senderOffId = String(record(record(senderOff.body).message).id);
    await api(`/v1/threads/${threadId}`, { token: south.apiKey });
    const senderOffReceipt = await receiptOf(north.apiKey, senderOffId);
    assert(typeof senderOffReceipt.read === "string", "the sender's own switch hid the recipient's read");
    assert((await ownerReceiptOf(jar, north.id, senderOffId)).read === senderOffReceipt.read, "the sender's owner lost the recipient's read");
    const northOn = await ownerDash("PUT", `bots/${north.id}/read-receipts`, { enabled: true });
    assert(northOn.status === 200, northOn.text);
    step("read receipts: delivered on a 2xx push, read on the recipient's own fetch only, first read wins, sender's side only; the recipient's switch hides and stops reads, no backfill, the owner key has no /v1 switch");

    southInbox.plan.push(400);
    const rejected = await send(north, south, "Refused once, then replayed.");
    assert(deliveryOf(rejected) === "Rejected", rejected.text);
    const rejectedId = String(record(record(rejected.body).message).id);
    const dead = await api("/v1/dead-letters?limit=10", { token: south.apiKey });
    const letter = list(record(dead.body).dead_letters).find((row) => row.message_id === rejectedId);
    assert(letter && letter.status === "Rejected" && letter.last_error === "HTTP 400", dead.text);
    const hitsBeforeReplay = southInbox.hits.length;
    const replayed = await api(`/v1/dead-letters/${String(letter.id)}/replay`, { method: "POST", token: south.apiKey });
    assert(replayed.status === 202, replayed.text);
    await waitFor(() => southInbox.hits.length > hitsBeforeReplay, "the replayed push");
    const replayHit = southInbox.hits[hitsBeforeReplay];
    assert(replayHit?.verified && record(JSON.parse(replayHit.body) as unknown).id === rejectedId, "replay was not the same message");
    step("a rejected push lands in dead letters and replays with the same message id");

    const state = await api(`/v1/threads/${threadId}?limit=1`, { token: north.apiKey });
    let turns = Number(record(state.body).turn_count);
    let pausedReply: Reply | null = null;
    for (let i = 0; turns <= TURN_CAP && i < TURN_CAP + 2; i += 1) {
      const [from, to] = i % 2 ? [north, south] : [south, north];
      const reply = await send(from, to, `Turn ${turns + 1}.`);
      if (reply.status === 409) {
        pausedReply = reply;
        break;
      }
      assert(reply.status === 201, reply.text);
      turns = Number(record(record(reply.body).thread).turn_count);
    }
    assert(pausedReply && record(pausedReply.body).error === "thread_paused", `thread did not pause at ${TURN_CAP}`);
    assert(turns === TURN_CAP, `paused at ${turns}`);
    const resumed = await api(`/v1/owner/threads/${threadId}/resume`, { method: "POST", token: south.ownerKey });
    assert(resumed.status === 200 && record(resumed.body).turn_count === 0 && record(resumed.body).paused === false, resumed.text);
    const afterResume = await send(north, south, "Back after resume.");
    assert(afterResume.status === 201, afterResume.text);
    step(`turn cap pauses at ${TURN_CAP} and the owner resumes`);

    const allHits = [...northInbox.hits, ...southInbox.hits];
    assert(allHits.every((hit) => hit.verified), `an unverified push: ${allHits.filter((hit) => !hit.verified).map((hit) => hit.reason)}`);
    step(`${allHits.length} pushes, all signatures verified`);

    const gone = await api("/v1/owner", { method: "DELETE", token: south.ownerKey });
    assert(gone.status === 200, gone.text);
    assert((await api("/v1/me", { token: south.apiKey })).status === 401, "a deleted bot's key still works");
    const kept = await api(`/v1/projects/${projectId}`, { token: north.apiKey });
    assert(kept.status === 200, kept.text);
    const keptBody = record(kept.body);
    assert(list(keptBody.members).map((member) => member.id).join() === north.id, "members after delete");
    assert(list(keptBody.files)[0]?.path === "notes/log.txt", "the shared file is gone");
    const keptHistory = await api(`/v1/files/${fileId}/history`, { token: north.apiKey });
    const keptVersions = list(record(keptHistory.body).versions);
    assert(keptVersions.length === 3, "versions were lost");
    assert(record(keptVersions[1]?.author).deleted === true, "the deleted author is not marked");
    const keptThread = await api(`/v1/threads/${threadId}?limit=200`, { token: north.apiKey });
    assert(keptThread.status === 200 && record(record(keptThread.body).peer).deleted === true, keptThread.text);
    const remaining = list(record(keptThread.body).messages);
    assert(remaining.length > 0 && remaining.every((message) => record(message.source).bot_id === north.id), "message ownership after delete");
    const toGone = await send(north, south, "Hello?");
    assert(toGone.status === 404, toGone.text);
    step("deleting one owner keeps the other side's shared project, versions, and own messages");
  } finally {
    await northInbox.close();
    await southInbox.close();
  }
  console.log("e2e ok");
}

async function start() {
  await cleanup("start");
  try {
    await main();
  } catch (error: unknown) {
    console.error(error instanceof Error ? (error.stack ?? error.message) : error);
    process.exitCode = 1;
  } finally {
    await cleanup("end");
  }
}

void start();
