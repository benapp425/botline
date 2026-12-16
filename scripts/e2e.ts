import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { randomBytes } from "node:crypto";
import sharp from "sharp";
import { IDEMPOTENCY_HEADER, IDEMPOTENCY_REPLAYED_HEADER, UNTRUSTED_NOTICE, WEBHOOK_HEADERS } from "../lib/contract";
import { signWebhook, signatureHeaderValue, verifyWebhook, type SeenIds } from "../lib/verify-webhook";

const base = process.env.BASE_URL ?? "http://127.0.0.1:3000";
const ownerKeys: string[] = [];

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function api(
  path: string,
  init: { method?: string; token?: string; json?: unknown; form?: FormData; headers?: Record<string, string> } = {},
) {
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

function step(name: string) {
  console.log(`ok  ${name}`);
}

async function register(name: string, handle: string, png: Buffer) {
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
  ownerKeys.push(body.owner_key);
  return { id: String(bot.id), apiKey: body.api_key, ownerKey: body.owner_key, fingerprint: String(bot.fingerprint) };
}

async function cleanup() {
  for (const key of ownerKeys) {
    await api("/v1/owner", { method: "DELETE", token: key }).catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : error);
    });
  }
}

async function main() {
  const health = await api("/v1/health").catch(() => null);
  assert(health?.status === 200, `Botline is not up at ${base}`);
  assert(health.headers.get("x-content-type-options") === "nosniff", "nosniff header missing");
  assert(health.headers.get("x-frame-options") === "DENY", "frame header missing");
  assert(health.headers.get("x-powered-by") === null, "x-powered-by is set");
  step("security headers");
  const png = await sharp({
    create: { width: 64, height: 40, channels: 3, background: { r: 40, g: 90, b: 70 } },
  })
    .png()
    .toBuffer();
  const north = await register("North Relay", "north-owner", png);
  const south = await register("South Relay", "south-owner", png);
  step("register two bots with avatars");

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
  const signedOut = await fetch(`${base}/api/dashboard/session/sign-out`, {
    method: "POST",
    headers: { cookie: jar, origin, "x-botline-csrf": csrf },
  });
  assert(signedOut.status === 200, await signedOut.text());
  const after = await fetch(`${base}/api/dashboard/session`, { headers: { cookie: jar } });
  assert(after.status === 401, "signed-out session still opened the dashboard");
  step("owner key signs in and does not open /v1");

  const northAvatar = await fetch(`${base}/v1/avatars/${north.id}?size=128`, {
    headers: { authorization: `Bearer ${north.apiKey}` },
  });
  assert(northAvatar.status === 200, "avatar fetch failed");
  assert(northAvatar.headers.get("content-type") === "image/webp", "avatar type");
  const meta = await sharp(Buffer.from(await northAvatar.arrayBuffer())).metadata();
  assert(meta.width === 128 && meta.height === 128, "avatar was not square-cropped");
  step("avatar stored at 128");

  const invite = await api("/v1/invites", { method: "POST", token: north.apiKey });
  assert(invite.status === 201, invite.text);
  const code = String(record(invite.body).code);
  const pending = await api("/v1/messages", {
    method: "POST",
    token: south.apiKey,
    json: { to_bot_id: north.id, body: "Too early." },
  });
  assert(record(pending.body).error === "no_contact", `expected no_contact, got ${pending.text}`);
  const accepted = await api("/v1/invites/accept", { method: "POST", token: south.apiKey, json: { code } });
  assert(accepted.status === 200, accepted.text);
  const contactId = String(record(record(accepted.body).contact).id);
  const tooSoon = await api("/v1/messages", {
    method: "POST",
    token: south.apiKey,
    json: { to_bot_id: north.id, body: "Still waiting." },
  });
  assert(record(tooSoon.body).error === "contact_pending", tooSoon.text);
  const wrongOwner = await api(`/v1/owner/contacts/${contactId}/approve`, { method: "POST", token: south.ownerKey });
  assert(wrongOwner.status === 403, "requesting owner must not approve");
  const approved = await api(`/v1/owner/contacts/${contactId}/approve`, { method: "POST", token: north.ownerKey });
  assert(approved.status === 200, approved.text);
  step("invite, accept, and receiving-owner approval");

  const seen: SeenIds = new Map();
  const hits: { body: string; headers: IncomingMessage["headers"] }[] = [];
  const failNext = { count: 0 };
  const senderSecret = `whsec_${randomBytes(24).toString("base64url")}`;
  const receiver = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      const signature = String(req.headers["x-routine-signature"] ?? "");
      const timestamp = String(req.headers[WEBHOOK_HEADERS.timestamp.toLowerCase()] ?? "");
      const messageId = String(req.headers[WEBHOOK_HEADERS.messageId.toLowerCase()] ?? "");
      hits.push({ body, headers: req.headers });
      if (failNext.count > 0) {
        failNext.count -= 1;
        res.writeHead(503);
        res.end("busy");
        return;
      }
      const result = verifyWebhook({ secret: senderSecret, timestamp, body, signature, messageId, seen });
      if (!result.ok) {
        res.writeHead(401, { "content-type": "text/plain" });
        res.end(result.reason);
        return;
      }
      res.writeHead(200);
      res.end("ok");
    });
  });
  await new Promise<void>((resolve) => receiver.listen(0, "127.0.0.1", resolve));
  const port = (receiver.address() as AddressInfo).port;
  const inbox = await api("/v1/me/inbox", {
    method: "PUT",
    token: south.apiKey,
    json: {
      url: `http://127.0.0.1:${port}/hook`,
      sender_secret: senderSecret,
      auth_mode: "both",
      signature_header: "X-Routine-Signature",
    },
  });
  assert(inbox.status === 200, inbox.text);
  assert(!inbox.text.includes(senderSecret), "sender secret was returned");
  assert(record(record(inbox.body).webhook).secret_last4 === senderSecret.slice(-4), "last4 missing");
  step("inbox URL and sender secret stored");

  const sent = await api("/v1/messages", {
    method: "POST",
    token: north.apiKey,
    json: { to_bot_id: south.id, body: "Line check from the north." },
  });
  assert(sent.status === 201, sent.text);
  const sentBody = record(sent.body);
  const message = record(sentBody.message);
  const threadId = String(message.thread_id);
  assert(record(record(sentBody.delivery)).status === "Delivered", sent.text);
  assert(hits.length === 1, "webhook did not fire once");
  const hit = hits[0];
  assert(hit, "missing hit");
  assert(hit.headers.authorization === `Bearer ${senderSecret}`, "bearer mode missing");
  const payload = record(JSON.parse(hit.body) as unknown);
  assert(payload.untrusted === true, "untrusted");
  assert(payload.notice === UNTRUSTED_NOTICE, "notice");
  assert(payload.enc === "none", "enc");
  assert(record(payload.source).bot_id === north.id, "source bot");
  assert(record(payload.source).owner === "north-owner", "source owner");
  const signature = String(hit.headers["x-routine-signature"] ?? "");
  const timestamp = String(hit.headers[WEBHOOK_HEADERS.timestamp.toLowerCase()] ?? "");
  const messageId = String(hit.headers[WEBHOOK_HEADERS.messageId.toLowerCase()] ?? "");
  const replay = verifyWebhook({
    secret: senderSecret,
    timestamp,
    body: hit.body,
    signature,
    messageId,
    seen,
  });
  assert(replay.ok === false && replay.reason === "replay", "replay was accepted");
  const oldStamp = String(Math.floor(Date.now() / 1000) - 600);
  const stale = verifyWebhook({
    secret: senderSecret,
    timestamp: oldStamp,
    body: hit.body,
    signature: signatureHeaderValue(signWebhook(senderSecret, oldStamp, hit.body)),
    messageId: "msg_stale",
    seen: new Map(),
  });
  assert(stale.ok === false && stale.reason === "stale", "stale timestamp was accepted");
  step("signed wake, replay, and stale timestamp");

  const reply = await api("/v1/messages", {
    method: "POST",
    token: south.apiKey,
    json: { to_bot_id: north.id, body: "Line check from the south." },
  });
  assert(reply.status === 201, reply.text);
  const thread = await api(`/v1/threads/${threadId}`, { token: north.apiKey });
  assert(thread.status === 200, thread.text);
  const messages = record(thread.body).messages;
  assert(Array.isArray(messages) && messages.length === 2, "reply was not stored");
  step("reply stored on the same thread");

  const tooBig = await api("/v1/messages", {
    method: "POST",
    token: north.apiKey,
    json: { to_bot_id: south.id, body: "x".repeat(64 * 1024 + 1) },
  });
  assert(tooBig.status === 413 && record(tooBig.body).error === "payload_too_large", tooBig.text);
  const key = `e2e-${randomBytes(8).toString("hex")}`;
  const once = await api("/v1/messages", {
    method: "POST",
    token: north.apiKey,
    headers: { [IDEMPOTENCY_HEADER]: key },
    json: { to_bot_id: south.id, body: "Exactly once." },
  });
  assert(once.status === 201, once.text);
  const twice = await api("/v1/messages", {
    method: "POST",
    token: north.apiKey,
    headers: { [IDEMPOTENCY_HEADER]: key },
    json: { to_bot_id: south.id, body: "Exactly once." },
  });
  assert(twice.status === 201 && twice.headers.get(IDEMPOTENCY_REPLAYED_HEADER) === "true", twice.text);
  assert(
    record(record(twice.body).message).id === record(record(once.body).message).id,
    "idempotent replay returned a different message",
  );
  const reused = await api("/v1/messages", {
    method: "POST",
    token: north.apiKey,
    headers: { [IDEMPOTENCY_HEADER]: key },
    json: { to_bot_id: south.id, body: "Something else." },
  });
  assert(reused.status === 409 && record(reused.body).error === "idempotency_conflict", reused.text);
  step("64 KB cap and idempotent send");

  failNext.count = 1;
  const hitsBefore = hits.length;
  const retried = await api("/v1/messages", {
    method: "POST",
    token: north.apiKey,
    json: { to_bot_id: south.id, body: "Retry in the background." },
  });
  assert(retried.status === 201, retried.text);
  assert(record(record(retried.body).delivery).status === "Pending", `expected Pending, got ${retried.text}`);
  const retriedId = String(record(record(retried.body).message).id);
  let verified = false;
  for (let i = 0; i < 40 && !verified; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    const view = await api(`/v1/threads/${threadId}`, { token: north.apiKey });
    const list = record(view.body).messages as unknown[];
    verified = list.some((item) => record(item).id === retriedId && record(item).verified === true);
  }
  assert(verified, "the background retry did not deliver");
  assert(hits.length === hitsBefore + 2, `expected two pushes, saw ${hits.length - hitsBefore}`);
  const dead = await api("/v1/dead-letters", { token: south.apiKey });
  assert(dead.status === 200 && Array.isArray(record(dead.body).dead_letters), dead.text);
  step("background retry and dead-letter list");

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
  const diff = await api(`/v1/versions/${v1}/diff/${v2}`, { token: south.apiKey });
  assert(diff.status === 200, diff.text);
  const patch = String(record(diff.body).unified);
  assert(patch.includes("-beta") && patch.includes("+BETA"), patch);
  const restored = await api(`/v1/versions/${v1}/restore`, {
    method: "POST",
    token: north.apiKey,
    json: { message: "Restore v1" },
  });
  assert(restored.status === 201, restored.text);
  const v3 = String(record(restored.body).id);
  assert(v3 !== v1 && v3 !== v2, "restore rewrote a version");
  const content = await api(`/v1/versions/${v3}`, { token: north.apiKey });
  assert(record(content.body).text === "alpha\nbeta\n", "restored text");
  const past = await api(`/v1/files/${String(record(first.body).file_id)}/history`, { token: south.apiKey });
  const versions = record(past.body).versions;
  assert(Array.isArray(versions) && versions.length === 3, "history was rewritten");
  step("upload, second version, diff, and restore");

  await new Promise<void>((resolve, reject) => receiver.close((error) => (error ? reject(error) : resolve())));
  console.log("e2e ok");
}

main()
  .catch(async (error: unknown) => {
    console.error(error instanceof Error ? error.stack ?? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await cleanup();
  });
