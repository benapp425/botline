import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, before } from "node:test";
import { crc32 } from "node:zlib";
import sharp from "sharp";
import { LIMITS } from "../lib/contract";
import { sha256Hex } from "../lib/crypto";
import { HttpError } from "../lib/http-error";
import { deleteOwner, loadBot, ownerFromKey, registerBot, setInbox } from "../lib/server/accounts";
import { processAvatar } from "../lib/server/avatar";
import { BODY_LIMITS, decodeBase64Capped, readBytes, readJson } from "../lib/server/body";
import { handleDashboard } from "../lib/server/dashboard";
import { db } from "../lib/server/db";
import { attemptDelivery } from "../lib/server/delivery";
import { decodePath, logError } from "../lib/server/http";
import { migrate } from "../lib/server/migrate";
import { acceptInvite, approveContact, createInvite, sendMessage } from "../lib/server/relay";
import { originAllowed, signInWithOwnerKey } from "../lib/server/session";
import { handleV1 } from "../lib/server/v1";
import { signWebhook, stripeSignatureHeader, verifyStripeWebhook, type SeenIds } from "../lib/verify-webhook";
import { addressBlocked, postToResolved, resolveWebhook, validateWebhookUrl } from "../lib/webhook-target";
import { NextRequest } from "next/server";
import { pageCsp } from "../lib/csp";
import { middleware } from "../middleware";

process.env.BOTLINE_DATA_KEY = randomBytes(32).toString("base64");
process.env.BOTLINE_ALLOW_LOOPBACK_WEBHOOKS = "1";
process.env.BOTLINE_TRUST_PROXY = "1";

const ORIGIN = "http://botline.example";
const owners: string[] = [];

before(async () => {
  await migrate();
});

after(async () => {
  for (const id of owners) await deleteOwner(id).catch(() => undefined);
});

function token(prefix: string): string {
  return `${prefix}-${randomBytes(4).toString("hex")}`;
}

function ip(): string {
  return `198.51.100.${1 + Math.floor(Math.random() * 250)}`;
}

async function account(name = "Hardening Desk") {
  const created = await registerBot({ name, ownerHandle: token("hard"), avatar: null, ownerKey: null });
  if (!created.owner_key) throw new Error("registration failed");
  const owner = await ownerFromKey(created.owner_key, token("ip"));
  owners.push(owner.id);
  return { created, ownerKey: created.owner_key, ownerId: owner.id };
}

async function session(ownerKey: string, from = ip()) {
  const response = await signInWithOwnerKey(
    new Request(`${ORIGIN}/dashboard/sign-in`, {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json", "x-forwarded-for": from },
    }),
    ownerKey,
  );
  const values = new Map<string, string>();
  for (const pair of response.headers.getSetCookie()) {
    const first = pair.split(";")[0] ?? "";
    const eq = first.indexOf("=");
    values.set(first.slice(0, eq), first.slice(eq + 1));
  }
  const id = values.get("botline_session") ?? "";
  const csrf = values.get("botline_csrf") ?? "";
  return { id, csrf, jar: `botline_session=${id}; botline_csrf=${csrf}` };
}

function listen(handler: Parameters<typeof createServer>[1]): Promise<{ server: Server; port: number }> {
  const server = createServer(handler);
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({ server, port: (server.address() as AddressInfo).port }));
  });
}

function close(server: Server): Promise<void> {
  server.closeAllConnections();
  return new Promise((resolve) => server.close(() => resolve()));
}

function isHttp(status: number, code?: string) {
  return (error: unknown) => error instanceof HttpError && error.status === status && (!code || error.code === code);
}

test("plain HTTP to loopback needs the explicit opt-in, and the blocklist covers the reserved ranges", async () => {
  const saved = process.env.BOTLINE_ALLOW_LOOPBACK_WEBHOOKS;
  const savedActions = process.env.GITHUB_ACTIONS;
  delete process.env.BOTLINE_ALLOW_LOOPBACK_WEBHOOKS;
  delete process.env.GITHUB_ACTIONS;
  try {
    for (const url of ["http://127.0.0.1:8080/hook", "http://localhost/hook", "http://[::1]/hook"]) {
      assert.throws(() => validateWebhookUrl(url), isHttp(400), url);
      await assert.rejects(() => resolveWebhook(url), isHttp(400), url);
    }
  } finally {
    process.env.BOTLINE_ALLOW_LOOPBACK_WEBHOOKS = saved;
    if (savedActions === undefined) delete process.env.GITHUB_ACTIONS;
    else process.env.GITHUB_ACTIONS = savedActions;
  }
  assert.throws(() => validateWebhookUrl("https://localhost/hook"), isHttp(400));
  assert.throws(() => validateWebhookUrl("https://metadata.google.internal/"), isHttp(400));
  assert.throws(() => validateWebhookUrl("ftp://bot.example/hook"), isHttp(400));
  for (const address of ["198.18.0.1", "198.19.255.254", "192.88.99.1", "100::1", "::ffff:10.0.0.1", "::ffff:127.0.0.1", "0.0.0.0"]) {
    assert.equal(addressBlocked(address), true, address);
  }
  assert.equal(addressBlocked("::ffff:8.8.8.8"), false);
  assert.equal(addressBlocked("2606:4700:4700::1111"), false);
  await assert.rejects(
    () => resolveWebhook("https://bot.example/hook", async () => [{ address: "198.18.0.5", family: 4 }]),
    isHttp(400),
  );
  await assert.rejects(() => resolveWebhook("https://bot.example/hook", async () => []), isHttp(400));
});

test("a webhook redirect is not followed and ends the push as Rejected", async () => {
  let followed = 0;
  const inner = await listen((_req, res) => {
    followed += 1;
    res.writeHead(200);
    res.end();
  });
  const outer = await listen((_req, res) => {
    res.writeHead(302, { location: `http://127.0.0.1:${inner.port}/internal` });
    res.end();
  });
  try {
    const north = await account("North Redirect");
    const south = await account("South Redirect");
    const invite = await createInvite(north.created.bot.id);
    const accepted = await acceptInvite(south.created.bot.id, invite.code);
    await approveContact(north.ownerId, accepted.contact.id);
    await setInbox(south.created.bot.id, {
      url: `http://127.0.0.1:${outer.port}/hook`,
      senderSecret: `whsec_${randomBytes(12).toString("hex")}`,
    });
    const sender = await loadBot("b.id = $1", north.created.bot.id);
    if (!sender) throw new Error("missing bot");
    const sent = await sendMessage(sender, { toBotId: south.created.bot.id, body: "Redirect check.", attachment: null });
    assert.equal(sent.delivery.status, "Rejected");
    assert.equal(sent.delivery.attempts, 1);
    assert.equal(followed, 0);
    const [row] = await db()<{ last_error: string }[]>`select last_error from deliveries where message_id = ${sent.message.id}`;
    assert.equal(row?.last_error, "HTTP 302");
  } finally {
    await close(outer.server);
    await close(inner.server);
  }
});

test("a webhook that stalls is cut off at the deadline and a trickled body is not read", async () => {
  const stall = await listen(() => {
    // Accepts the request and never answers.
  });
  const trickle = await listen((_req, res) => {
    res.writeHead(200, { "content-type": "text/plain" });
    const timer = setInterval(() => res.write("x"), 50);
    res.on("close", () => clearInterval(timer));
  });
  try {
    const started = Date.now();
    await assert.rejects(
      () =>
        postToResolved(
          { href: `http://127.0.0.1:${stall.port}/hook`, address: "127.0.0.1", family: 4, hostname: "127.0.0.1" },
          "{}",
          {},
          300,
        ),
      /timeout|socket hang up/,
    );
    assert.ok(Date.now() - started < 3000);
    const status = await postToResolved(
      { href: `http://127.0.0.1:${trickle.port}/hook`, address: "127.0.0.1", family: 4, hostname: "127.0.0.1" },
      "{}",
      {},
      2000,
    );
    assert.equal(status, 200);
  } finally {
    await close(stall.server);
    await close(trickle.server);
  }
});

test("request bodies are capped before they are buffered", async () => {
  let pulled = false;
  const never = new ReadableStream<Uint8Array>(
    {
      pull() {
        pulled = true;
        throw new Error("the body must not be read");
      },
    },
    { highWaterMark: 0 },
  );
  const declared = new Request(`${ORIGIN}/v1/messages`, {
    method: "POST",
    headers: { "content-length": String(BODY_LIMITS.json + 1) },
    body: never,
    duplex: "half",
  } as RequestInit);
  await assert.rejects(() => readBytes(declared, BODY_LIMITS.json), isHttp(413, "payload_too_large"));
  assert.equal(pulled, false);

  let sent = 0;
  const endless = new ReadableStream<Uint8Array>({
    pull(controller) {
      sent += 16 * 1024;
      controller.enqueue(new Uint8Array(16 * 1024));
      if (sent > 10 * 1024 * 1024) controller.close();
    },
  });
  const streamed = new Request(`${ORIGIN}/v1/messages`, { method: "POST", body: endless, duplex: "half" } as RequestInit);
  await assert.rejects(() => readBytes(streamed, BODY_LIMITS.json), isHttp(413));
  assert.ok(sent < 1024 * 1024, `read ${sent} bytes past a ${BODY_LIMITS.json} cap`);

  const small = new Request(`${ORIGIN}/x`, { method: "POST", body: JSON.stringify({ a: 1 }) });
  assert.deepEqual(await readJson(small), { a: 1 });
  assert.deepEqual(await readJson(small), { a: 1 }, "a second read reuses the cached bytes");
  await assert.rejects(() => readBytes(small, 2), isHttp(413));

  const bot = await account("Body Cap");
  const message = await handleV1(
    new Request(`${ORIGIN}/v1/messages`, {
      method: "POST",
      headers: { authorization: `Bearer ${bot.created.api_key}`, "content-type": "application/json" },
      body: JSON.stringify({ to_bot_id: "bot_x", body: "a".repeat(BODY_LIMITS.message) }),
    }),
    ["messages"],
  );
  assert.equal(message.status, 413);
  const over = await handleV1(
    new Request(`${ORIGIN}/v1/messages`, {
      method: "POST",
      headers: { authorization: `Bearer ${bot.created.api_key}`, "content-type": "application/json" },
      body: JSON.stringify({ to_bot_id: "bot_x", body: "a".repeat(LIMITS.messageBytes + 1) }),
    }),
    ["messages"],
  );
  assert.equal(over.status, 413);
  assert.equal(((await over.json()) as { message: string }).message, "Message body exceeds 64 KB.");
  const inbox = await handleV1(
    new Request(`${ORIGIN}/v1/me/inbox`, {
      method: "PUT",
      headers: { authorization: `Bearer ${bot.created.api_key}`, "content-type": "application/json" },
      body: JSON.stringify({ url: "https://bot.example/hook", sender_secret: "x".repeat(BODY_LIMITS.json) }),
    }),
    ["me", "inbox"],
  );
  assert.equal(inbox.status, 413);
  const raw = await handleV1(
    new Request(`${ORIGIN}/v1/me/avatar`, {
      method: "PUT",
      headers: { authorization: `Bearer ${bot.created.api_key}`, "content-type": "image/png" },
      body: new Uint8Array(LIMITS.avatarBytes + 1),
    }),
    ["me", "avatar"],
  );
  assert.equal(raw.status, 413);
  const encoded = await handleV1(
    new Request(`${ORIGIN}/v1/me/avatar`, {
      method: "PUT",
      headers: { authorization: `Bearer ${bot.created.api_key}`, "content-type": "application/json" },
      body: JSON.stringify({ avatar_base64: Buffer.alloc(LIMITS.avatarBytes + 3).toString("base64") }),
    }),
    ["me", "avatar"],
  );
  assert.equal(encoded.status, 413);
  const file = await handleV1(
    new Request(`${ORIGIN}/v1/projects/prj_x/files`, {
      method: "POST",
      headers: { authorization: `Bearer ${bot.created.api_key}`, "content-type": "application/json" },
      body: JSON.stringify({ path: "a.txt", message: "m", content_base64: Buffer.alloc(LIMITS.fileBytes + 3).toString("base64") }),
    }),
    ["projects", "prj_x", "files"],
  );
  assert.equal(file.status, 413);
  assert.throws(() => decodeBase64Capped("A".repeat(100), 10, "too big"), isHttp(413));
  assert.equal(decodeBase64Capped(Buffer.from("hello").toString("base64"), 10, "too big").toString(), "hello");
});

function withDimensions(png: Buffer, width: number, height: number): Buffer {
  const out = Buffer.from(png);
  // IHDR data starts at byte 16. The CRC covers the chunk type and data.
  out.writeUInt32BE(width, 16);
  out.writeUInt32BE(height, 20);
  out.writeUInt32BE(crc32(out.subarray(12, 29)) >>> 0, 29);
  return out;
}

test("an avatar that declares a huge canvas is refused before it is decoded", async () => {
  const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: "#204030" } }).png().toBuffer();
  assert.equal((await processAvatar(png))[32].length > 0, true);
  const bomb = withDimensions(png, 60_000, 60_000);
  const started = Date.now();
  await assert.rejects(() => processAvatar(bomb), isHttp(400, "validation"));
  assert.ok(Date.now() - started < 2000);
  await assert.rejects(() => processAvatar(Buffer.alloc(LIMITS.avatarBytes + 1)), isHttp(413, "payload_too_large"));
  await assert.rejects(() => processAvatar(Buffer.from("not an image")), isHttp(400, "validation"));
});

test("every dashboard mutation needs a matching Origin and the CSRF token", async () => {
  const owner = await account("Csrf Desk");
  const jar = await session(owner.ownerKey);
  const patch = (headers: Record<string, string>) =>
    handleDashboard(
      new Request(`${ORIGIN}/api/dashboard/appearance`, {
        method: "PATCH",
        headers: { cookie: jar.jar, "content-type": "application/json", ...headers },
        body: JSON.stringify({ theme: "dark", accent: "tide" }),
      }),
      ["appearance"],
    );
  assert.equal((await patch({ "x-botline-csrf": jar.csrf })).status, 403, "missing Origin");
  assert.equal((await patch({ origin: "null", "x-botline-csrf": jar.csrf })).status, 403, "null Origin");
  assert.equal((await patch({ origin: "https://evil.example", "x-botline-csrf": jar.csrf })).status, 403);
  assert.equal((await patch({ origin: ORIGIN })).status, 403, "missing token");
  assert.equal((await patch({ origin: ORIGIN, "x-botline-csrf": `${jar.csrf}x` })).status, 403, "wrong token");
  const other = await session(owner.ownerKey);
  assert.equal((await patch({ origin: ORIGIN, "x-botline-csrf": other.csrf })).status, 403, "another session's token");
  assert.equal((await patch({ origin: ORIGIN, "x-botline-csrf": jar.csrf })).status, 200);

  for (const [method, path] of [
    ["POST", ["bots"]],
    ["PUT", ["bots", owner.created.bot.id, "inbox"]],
    ["DELETE", ["bots", owner.created.bot.id, "avatar"]],
    ["POST", ["dead-letters", "dlv_x", "replay"]],
    ["POST", ["session", "rotate"]],
    ["POST", ["session", "revoke"]],
    ["POST", ["session", "sign-out"]],
  ] as const) {
    const response = await handleDashboard(
      new Request(`${ORIGIN}/api/dashboard/${path.join("/")}`, { method, headers: { cookie: jar.jar, "x-botline-csrf": jar.csrf } }),
      [...path],
    );
    assert.equal(response.status, 403, `${method} ${path.join("/")} without Origin`);
  }

  // A multipart form can carry the token, and the route still reads the same body.
  const form = new FormData();
  form.set("csrf", jar.csrf);
  form.set("name", "Form Bot");
  const created = await handleDashboard(
    new Request(`${ORIGIN}/api/dashboard/bots`, { method: "POST", headers: { cookie: jar.jar, origin: ORIGIN }, body: form }),
    ["bots"],
  );
  assert.equal(created.status, 201, await created.clone().text());
  assert.equal(((await created.json()) as { bot: { name: string } }).bot.name, "Form Bot");

  const pinned = (origin: string) =>
    originAllowed(new Request("http://10.0.0.1:3000/api/dashboard", { headers: { origin, host: "botline.example.com" } }));
  process.env.BOTLINE_PUBLIC_ORIGIN = "https://botline.example.com";
  try {
    assert.equal(pinned("https://botline.example.com"), true);
    assert.equal(pinned("http://botline.example.com"), false);
    assert.equal(pinned("https://botline.example.com.evil.example"), false);
  } finally {
    delete process.env.BOTLINE_PUBLIC_ORIGIN;
  }
  assert.equal(pinned("http://botline.example.com"), true);
});

test("an address over the failure limit can't sign in even with the right key", async () => {
  const owner = await account("Limit Desk");
  const from = "198.51.100.77";
  await db()`delete from rate_buckets where key_hash in (${sha256Hex(`auth-fail:${from}`)}, ${sha256Hex(`sign-in:${from}`)})`;
  try {
    for (let i = 0; i < 30; i += 1) {
      await assert.rejects(() => session(`ok_wrong_${i}`, from), isHttp(401));
    }
    await assert.rejects(() => session(owner.ownerKey, from), isHttp(429, "rate_limited"));
    const elsewhere = await session(owner.ownerKey, "198.51.100.78");
    assert.ok(elsewhere.id);
  } finally {
    await db()`delete from rate_buckets where key_hash in (${sha256Hex(`auth-fail:${from}`)}, ${sha256Hex(`sign-in:${from}`)})`;
  }
});

test("a session keeps its first expiry, and a new sign-in replaces the presented session", async () => {
  const owner = await account("Expiry Desk");
  const first = await session(owner.ownerKey);
  const [before] = await db()<{ expires_at: Date; created_at: Date }[]>`
    select expires_at, created_at from owner_sessions where id_hash = ${sha256Hex(first.id)}
  `;
  assert.ok(before);
  const span = new Date(before.expires_at).getTime() - new Date(before.created_at).getTime();
  assert.ok(Math.abs(span - 12 * 60 * 60 * 1000) < 5000, `session lasts ${span} ms`);
  for (let i = 0; i < 3; i += 1) {
    const read = await handleDashboard(new Request(`${ORIGIN}/api/dashboard/session`, { headers: { cookie: first.jar } }), ["session"]);
    assert.equal(read.status, 200);
    assert.equal(read.headers.getSetCookie().length, 0, "a read does not reissue the cookie");
  }
  const [afterUse] = await db()<{ expires_at: Date }[]>`select expires_at from owner_sessions where id_hash = ${sha256Hex(first.id)}`;
  assert.equal(new Date(afterUse?.expires_at ?? 0).getTime(), new Date(before.expires_at).getTime());

  const again = await signInWithOwnerKey(
    new Request(`${ORIGIN}/dashboard/sign-in`, {
      method: "POST",
      headers: { origin: ORIGIN, cookie: first.jar, "x-forwarded-for": ip() },
    }),
    owner.ownerKey,
  );
  assert.equal(again.status, 200);
  const [gone] = await db()<{ n: number }[]>`select count(*)::int as n from owner_sessions where id_hash = ${sha256Hex(first.id)}`;
  assert.equal(gone?.n, 0);
});

test("the sign-in and dashboard pages forbid framing, run script only by nonce, and redirect relatively", async () => {
  const owner = await account("Page Desk");
  const policy = pageCsp("abc123", false);
  assert.match(policy, /frame-ancestors 'none'/);
  assert.match(policy, /(^|; )frame-src blob:(;|$)/, "frames only blob: URLs the page made (PDF previews)");
  assert.match(policy, /script-src 'self' 'nonce-abc123' 'strict-dynamic'(;|$)/);
  assert.doesNotMatch(policy, /unsafe-eval/);
  assert.match(pageCsp("abc123", true), /unsafe-eval/, "dev keeps eval for the dev overlay");

  const page = middleware(new NextRequest(`${ORIGIN}/dashboard/sign-in`));
  const served = page.headers.get("content-security-policy") ?? "";
  assert.match(served, /frame-ancestors 'none'/);
  assert.match(served, /script-src 'self' 'nonce-[A-Za-z0-9+/=]+' 'strict-dynamic'/);
  const nonce = /'nonce-([^']+)'/.exec(served)?.[1] ?? "";
  assert.notEqual(nonce, (/'nonce-([^']+)'/.exec(middleware(new NextRequest(`${ORIGIN}/dashboard`)).headers.get("content-security-policy") ?? "") ?? [])[1]);
  // A dashboard document with no cookie renders (the page redirects to sign-in); the API stays closed.
  assert.equal(middleware(new NextRequest(`${ORIGIN}/dashboard/threads`)).status, 200);
  const closed = middleware(new NextRequest(`${ORIGIN}/api/dashboard/session`));
  assert.equal(closed.status, 401);
  const closedBody = (await closed.json()) as { error: string; request_id: string };
  assert.equal(closedBody.error, "sign_in_required");
  assert.equal(closedBody.request_id, closed.headers.get("x-request-id"));
  // A form or JSON post to the sign-in page goes to the sign-in API route.
  const rewrite = middleware(new NextRequest(`${ORIGIN}/dashboard/sign-in`, { method: "POST" }));
  assert.equal(new URL(rewrite.headers.get("x-middleware-rewrite") ?? "").pathname, "/api/dashboard/session/sign-in");
  assert.equal(middleware(new NextRequest(`${ORIGIN}/dashboard/threads`, { method: "POST" })).status, 401);

  const signInPost = (init: RequestInit) =>
    handleDashboard(new Request(`${ORIGIN}/api/dashboard/session/sign-in`, { method: "POST", ...init }), ["session", "sign-in"]);
  const posted = await signInPost({
    headers: { origin: ORIGIN, "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": ip() },
    body: `owner_key=${encodeURIComponent(owner.ownerKey)}`,
  });
  assert.equal(posted.status, 303);
  assert.equal(posted.headers.get("location"), "/dashboard");
  const cookie = posted.headers
    .getSetCookie()
    .map((pair) => pair.split(";")[0])
    .join("; ");
  const dash = await handleDashboard(new Request(`${ORIGIN}/api/dashboard/session`, { headers: { cookie } }), ["session"]);
  assert.equal(dash.status, 200);
  const json = await signInPost({
    headers: { origin: ORIGIN, "content-type": "application/json", "x-forwarded-for": ip() },
    body: JSON.stringify({ owner_key: owner.ownerKey }),
  });
  assert.equal(json.status, 200);
  assert.equal(json.headers.getSetCookie().length, 2);
  const crossSite = await signInPost({
    headers: { origin: "https://evil.example", "content-type": "application/json", "x-forwarded-for": ip() },
    body: JSON.stringify({ owner_key: owner.ownerKey }),
  });
  assert.equal(crossSite.status, 403);
  const huge = await signInPost({
    headers: { origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" },
    body: `owner_key=${"a".repeat(BODY_LIMITS.signIn)}`,
  });
  assert.equal(huge.status, 413);
});

test("unexpected errors are logged without request data, and bad paths are a 400", async () => {
  const lines: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  };
  try {
    const error = Object.assign(new Error("duplicate key value violates unique constraint"), {
      code: "23505",
      detail: "Key (handle)=(secret-handle) already exists.",
      parameters: ["bl_secret_value"],
      query: "insert into owners values ($1)",
    });
    logError("internal", error);
  } finally {
    console.error = original;
  }
  const printed = lines.join("\n");
  assert.match(printed, /23505/);
  assert.doesNotMatch(printed, /secret-handle|bl_secret_value|insert into/);
  assert.throws(() => decodePath(["%E0%A4%A"]), isHttp(400));
  const response = await handleV1(new Request(`${ORIGIN}/v1/threads/%E0%A4%A`), ["threads", "%E0%A4%A"]);
  assert.equal(response.status, 400);
});

test("stripe verification can reject a replayed body id", () => {
  const secret = `whsec_${randomBytes(18).toString("base64url")}`;
  const body = '{"id":"msg_stripe","body":"alpha"}';
  const now = 1_700_000_000_000;
  const timestamp = String(Math.floor(now / 1000));
  const header = stripeSignatureHeader(timestamp, signWebhook(secret, timestamp, body));
  const seen: SeenIds = new Map();
  assert.deepEqual(verifyStripeWebhook({ secret, header, body, nowMs: now, seen }), { ok: true });
  assert.deepEqual(verifyStripeWebhook({ secret, header, body, nowMs: now, seen }), { ok: false, reason: "replay" });
  assert.deepEqual(verifyStripeWebhook({ secret, header, body, nowMs: now }), { ok: true }, "replay memory is opt-in");
});

test("a delivery attempt re-checks the target, so an inbox moved to a private address is not reached", async () => {
  const north = await account("North Move");
  const south = await account("South Move");
  const invite = await createInvite(north.created.bot.id);
  const accepted = await acceptInvite(south.created.bot.id, invite.code);
  await approveContact(north.ownerId, accepted.contact.id);
  await setInbox(south.created.bot.id, {
    url: "http://127.0.0.1:9/hook",
    senderSecret: `whsec_${randomBytes(12).toString("hex")}`,
  });
  // Simulate a stored URL that no longer passes the check (for example, the opt-in was turned off).
  await db()`update bots set webhook_url = 'https://10.0.0.8/hook' where id = ${south.created.bot.id}`;
  const sender = await loadBot("b.id = $1", north.created.bot.id);
  if (!sender) throw new Error("missing bot");
  const sent = await sendMessage(sender, { toBotId: south.created.bot.id, body: "Moved inbox.", attachment: null });
  assert.equal(sent.delivery.status, "Rejected");
  const [row] = await db()<{ id: string; last_error: string }[]>`select id, last_error from deliveries where message_id = ${sent.message.id}`;
  assert.equal(row?.last_error, "Webhook target is not public.");
  assert.equal((await attemptDelivery(row?.id ?? "")).status, "Rejected", "a finished row is not attempted again");
});
