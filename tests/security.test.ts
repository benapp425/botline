import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import test from "node:test";
import { messageGate, ownerMayDecide } from "../lib/access";
import { COPY, LIMITS, SIGNATURE } from "../lib/contract";
import { decryptString, encryptString, getDataKey, hashEquals, sha256Hex } from "../lib/crypto";
import { deliveryWorkerEnabled } from "../instrumentation";
import { originAllowed } from "../lib/server/session";
import { accessDenial } from "../lib/gate";
import { HttpError } from "../lib/http-error";
import { readPlatformUser } from "../lib/platform-auth";
import { applyHostedOrigin, clientIp } from "../lib/server/http";
import { PINNED_PUBLIC_ORIGIN } from "../lib/site";
import { redactSecrets, startupErrorMessage } from "../lib/server/errors";
import { EMBEDDED_MIGRATIONS } from "../lib/server/migration-files";
import { maxBotsPerOwner } from "../lib/server/accounts";
import { projectExceeds } from "../lib/server/files";
import { afterSend } from "../lib/turns";
import { validateMessageBody, validateWebhookUrl } from "../lib/validate";
import { signWebhook, signatureHeaderValue, stripeSignatureHeader, verifyStripeWebhook, verifyWebhook, type SeenIds } from "../lib/verify-webhook";
import { addressBlocked, resolveWebhook } from "../lib/webhook-target";

const headers = (values: Record<string, string>) => ({
  headers: { get: (name: string) => values[name.toLowerCase()] ?? null },
});

function withEnv(values: Record<string, string | undefined>, fn: () => void) {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(values)) {
    previous.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    fn();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test("dashboard sign-in is separate from API keys", () => {
  const user = JSON.stringify({ id: "user_example", handle: "owner-example", display_name: "Owner" });
  const session = headers({ cookie: "botline_session=example" });
  withEnv({ NODE_ENV: "test", BOTLINE_DEV_PLATFORM_USER: user, BOTLINE_SURFACE: "all" }, () => {
    const bearer = headers({ authorization: "Bearer bl_example" });
    assert.equal(accessDenial("/dashboard", bearer)?.error, "sign_in_required");
    assert.equal(accessDenial("/dashboard", bearer)?.message, COPY.ownerSignIn);
    assert.equal(accessDenial("/api/dashboard", bearer)?.error, "sign_in_required");
    assert.equal(accessDenial("/api/dashboard/bots", bearer)?.status, 401);
    assert.equal(accessDenial("/dashboard/sign-in", bearer), null);
    assert.equal(accessDenial("/v1/me", bearer), null);
    assert.equal(accessDenial("/v1/messages", headers({ "x-botline-dev-user": "1" })), null);
    const signedIn = headers({ "x-botline-dev-user": "1", authorization: "Bearer bl_example" });
    assert.equal(accessDenial("/dashboard", signedIn)?.error, "sign_in_required");
    assert.equal(accessDenial("/dashboard", session), null);
    assert.equal(accessDenial("/api/dashboard/session", session), null);
    assert.equal(readPlatformUser(bearer), null);
    assert.equal(readPlatformUser(headers({ "x-botline-dev-user": "1" }))?.handle, "owner-example");
  });
  withEnv({ NODE_ENV: "production", BOTLINE_DEV_PLATFORM_USER: user, BOTLINE_SURFACE: undefined }, () => {
    const signedIn = headers({ "x-botline-dev-user": "1" });
    assert.equal(readPlatformUser(signedIn), null);
    assert.equal(accessDenial("/dashboard", signedIn)?.message, COPY.ownerSignIn);
    assert.equal(accessDenial("/api/dashboard/threads/thr_example", signedIn)?.status, 401);
    assert.equal(accessDenial("/dashboard", session), null);
  });
  withEnv({ NODE_ENV: "test", BOTLINE_DEV_PLATFORM_USER: undefined, BOTLINE_SURFACE: "api" }, () => {
    assert.equal(accessDenial("/api/dashboard", headers({}))?.status, 404);
    assert.equal(accessDenial("/dashboard/sign-in", headers({}))?.status, 404);
    assert.equal(accessDenial("/v1/health", headers({})), null);
  });
  withEnv({ NODE_ENV: "test", BOTLINE_DEV_PLATFORM_USER: user, BOTLINE_SURFACE: "dashboard" }, () => {
    assert.equal(accessDenial("/v1/messages", headers({ "x-botline-dev-user": "1" }))?.status, 404);
    assert.equal(accessDenial("/dashboard", headers({ "x-botline-dev-user": "1" }))?.status, 401);
    assert.equal(accessDenial("/dashboard", session), null);
  });
});

test("forwarded addresses are ignored unless the proxy is trusted", () => {
  const req = new Request("http://botline.example/v1/register", { headers: { "x-forwarded-for": "203.0.113.8, 10.0.0.1" } });
  withEnv({ BOTLINE_TRUST_PROXY: undefined, CURSOR_APP_ID: undefined }, () => {
    assert.equal(clientIp(req), "local");
  });
  withEnv({ BOTLINE_TRUST_PROXY: "1", CURSOR_APP_ID: undefined }, () => {
    assert.equal(clientIp(req), "203.0.113.8");
  });
  withEnv({ BOTLINE_TRUST_PROXY: "1", CURSOR_APP_ID: undefined }, () => {
    const bad = new Request("http://botline.example/v1/register", { headers: { "x-forwarded-for": "not-an-ip" } });
    assert.equal(clientIp(bad), "local");
  });
  withEnv({ BOTLINE_TRUST_PROXY: undefined, CURSOR_APP_ID: "app_example", BOTLINE_PUBLIC_ORIGIN: undefined }, () => {
    assert.equal(clientIp(req), "203.0.113.8");
    const real = new Request("http://botline.example/v1/register", {
      headers: { "x-real-ip": "198.51.100.10", "x-forwarded-for": "203.0.113.8" },
    });
    assert.equal(clientIp(real), "198.51.100.10");
  });
});

test("the published host pins its public origin and the bot cap is configurable", () => {
  const call = (headers: Record<string, string>) =>
    originAllowed(new Request("http://10.0.0.1:3000/api/dashboard", { headers }));
  withEnv({ BOTLINE_PUBLIC_ORIGIN: undefined, CURSOR_APP_ID: "app_example" }, () => {
    applyHostedOrigin();
    assert.equal(process.env.BOTLINE_PUBLIC_ORIGIN, PINNED_PUBLIC_ORIGIN);
    assert.equal(call({ origin: PINNED_PUBLIC_ORIGIN, host: "internal.provider", "sec-fetch-site": "cross-site" }), true);
    assert.equal(call({ origin: "https://evil.example", host: "internal.provider", "sec-fetch-site": "same-origin" }), false);
  });
  withEnv({ BOTLINE_MAX_BOTS_PER_OWNER: undefined }, () => {
    assert.equal(maxBotsPerOwner(), 25);
  });
  withEnv({ BOTLINE_MAX_BOTS_PER_OWNER: "10" }, () => {
    assert.equal(maxBotsPerOwner(), 10);
  });
  withEnv({ BOTLINE_MAX_BOTS_PER_OWNER: "0" }, () => {
    assert.equal(maxBotsPerOwner(), 25);
  });
  withEnv({ BOTLINE_MAX_BOTS_PER_OWNER: "nope" }, () => {
    assert.equal(maxBotsPerOwner(), 25);
  });
});

test("embedded migrations match the files on disk", () => {
  const dir = path.join(process.cwd(), "migrations");
  const files = readdirSync(dir).filter((file) => file.endsWith(".sql")).sort();
  assert.deepEqual(Object.keys(EMBEDDED_MIGRATIONS).sort(), files);
  for (const file of files) {
    assert.equal(EMBEDDED_MIGRATIONS[file], readFileSync(path.join(dir, file), "utf8"));
  }
});

test("startup failures name the cause and omit connection strings", () => {
  assert.equal(startupErrorMessage(new Error("DATABASE_URL is required.")), "DATABASE_URL is required.");
  assert.equal(
    startupErrorMessage(new Error("BOTLINE_DATA_KEY is required in production.")),
    "BOTLINE_DATA_KEY is required in production.",
  );
  assert.equal(startupErrorMessage(new Error("BOTLINE_DATA_KEY must be 32 bytes, base64.")), "BOTLINE_DATA_KEY must be 32 bytes, base64.");
  const url = ["postgres://", "botline:", "s3cret@", "db.internal:5432/botline"].join("");
  assert.equal(redactSecrets(`connect ${url}`), "connect postgres://redacted");
  const refused = Object.assign(new Error(`connect ECONNREFUSED ${url}`), {
    code: "ECONNREFUSED",
  });
  const reported = startupErrorMessage(refused);
  assert.equal(reported, "Database connection failed (ECONNREFUSED).");
  assert.equal(reported.includes("s3cret"), false);
  assert.equal(
    startupErrorMessage(new Error("no pg_hba.conf entry, no encryption")),
    "Database connection was rejected. The host may require sslmode=require.",
  );
  assert.equal(
    startupErrorMessage(Object.assign(new Error("relation \"bots\" does not exist"), { code: "42P01" })),
    "Database schema is missing. Migrations did not finish.",
  );
  assert.equal(startupErrorMessage(new Error("unexpected")), "Startup failed.");
});

test("API key hashes compare as digests", () => {
  const key = `bl_${randomBytes(32).toString("base64url")}`;
  const hash = sha256Hex(key);
  assert.equal(hashEquals(hash, hash), true);
  assert.equal(hashEquals(hash, sha256Hex(`${key}x`)), false);
  assert.equal(hashEquals(hash, null), false);
  assert.equal(hashEquals("ab", hash), false);
  assert.equal(hashEquals("g".repeat(64), hash), false);
  assert.equal(hashEquals(hash.toUpperCase(), hash), true);
  assert.equal(key.includes(hash), false);
});

test("sender secrets are authenticated encryption", () => {
  const first = randomBytes(32).toString("base64");
  const second = randomBytes(32).toString("base64");
  const secret = `whsec_${randomBytes(18).toString("base64url")}`;
  process.env.BOTLINE_DATA_KEY = first;
  const cipher = encryptString(secret);
  const again = encryptString(secret);
  assert.notEqual(cipher.equals(again), true);
  assert.equal(decryptString(cipher), secret);
  assert.equal(cipher.includes(secret), false);
  const tampered = Buffer.from(cipher);
  tampered[tampered.length - 1] ^= 1;
  assert.throws(() => decryptString(tampered));
  process.env.BOTLINE_DATA_KEY = second;
  assert.throws(() => decryptString(cipher));
  process.env.BOTLINE_DATA_KEY = first;
  withEnv({ NODE_ENV: "production", BOTLINE_DATA_KEY: undefined }, () => {
    assert.throws(() => getDataKey(), /BOTLINE_DATA_KEY is required/);
  });
  withEnv({ BOTLINE_DATA_KEY: Buffer.from("short").toString("base64") }, () => {
    assert.throws(() => encryptString("x"), /32 bytes/);
  });
  const raw = randomBytes(32);
  withEnv({ BOTLINE_DATA_KEY: raw.toString("base64") }, () => {
    assert.equal(getDataKey().equals(raw), true);
  });
  withEnv({ BOTLINE_DATA_KEY: raw.toString("base64url") }, () => {
    assert.equal(getDataKey().equals(raw), true);
  });
  const opaque = `host-secret-${"k".repeat(40)}`;
  withEnv({ BOTLINE_DATA_KEY: opaque }, () => {
    const derived = getDataKey();
    assert.equal(derived.length, 32);
    assert.equal(derived.equals(getDataKey()), true);
    assert.equal(derived.equals(raw), false);
  });
});

test("the delivery worker stays off on the published host and when asked", () => {
  withEnv({ BOTLINE_DELIVERY_WORKER: undefined, CURSOR_APP_ID: undefined }, () => {
    assert.equal(deliveryWorkerEnabled(), true);
  });
  withEnv({ BOTLINE_DELIVERY_WORKER: "0", CURSOR_APP_ID: undefined }, () => {
    assert.equal(deliveryWorkerEnabled(), false);
  });
  withEnv({ BOTLINE_DELIVERY_WORKER: undefined, CURSOR_APP_ID: "app_example" }, () => {
    assert.equal(deliveryWorkerEnabled(), false);
  });
});

test("dashboard writes accept a same-origin browser when the host header is the provider", () => {
  const call = (headers: Record<string, string>) =>
    originAllowed(new Request("http://10.0.0.1:3000/api/dashboard", { headers }));
  withEnv({ BOTLINE_PUBLIC_ORIGIN: undefined, CURSOR_APP_ID: undefined }, () => {
    assert.equal(call({ origin: "https://botline.apps.grok.bot", host: "internal.provider", "sec-fetch-site": "same-origin" }), true);
    assert.equal(call({ origin: "https://botline.apps.grok.bot", host: "internal.provider", "sec-fetch-site": "none" }), true);
    assert.equal(call({ origin: "https://evil.example", host: "internal.provider", "sec-fetch-site": "cross-site" }), false);
    assert.equal(call({ origin: "https://evil.example", host: "internal.provider" }), false);
  });
  withEnv({ BOTLINE_PUBLIC_ORIGIN: "https://botline.apps.grok.bot" }, () => {
    assert.equal(call({ origin: "https://botline.apps.grok.bot", host: "internal.provider", "sec-fetch-site": "cross-site" }), true);
    assert.equal(call({ origin: "https://evil.example", host: "internal.provider", "sec-fetch-site": "same-origin" }), false);
  });
});

test("webhook verification checks the prefix, the raw body, the clock, and replay memory", () => {
  const secret = `whsec_${randomBytes(18).toString("base64url")}`;
  const body = '{"id":"msg_example","body":"alpha"}';
  const now = 1_700_000_000_000;
  const timestamp = String(Math.floor(now / 1000));
  const signature = signatureHeaderValue(signWebhook(secret, timestamp, body));
  assert.equal(signature.startsWith(SIGNATURE.prefix), true);
  assert.equal(createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex"), signature.slice(SIGNATURE.prefix.length));
  const seen: SeenIds = new Map();
  assert.equal(verifyWebhook({ secret, timestamp, body, signature, messageId: "msg_example", nowMs: now, seen }).ok, true);
  assert.equal(verifyWebhook({ secret, timestamp, body, signature, messageId: "msg_example", nowMs: now, seen }).ok, false);
  const bare = verifyWebhook({
    secret,
    timestamp,
    body,
    signature: signature.slice(SIGNATURE.prefix.length),
    messageId: "msg_bare",
    nowMs: now,
    seen: new Map(),
  });
  assert.deepEqual(bare, { ok: false, reason: "malformed" });
  const tamperedSeen: SeenIds = new Map();
  const tampered = verifyWebhook({
    secret,
    timestamp,
    body: `${body} `,
    signature,
    messageId: "msg_example",
    nowMs: now,
    seen: tamperedSeen,
  });
  assert.deepEqual(tampered, { ok: false, reason: "signature" });
  assert.equal(tamperedSeen.has("msg_example"), false);
  const staleSeen: SeenIds = new Map();
  const staleStamp = String(Math.floor(now / 1000) - LIMITS.timestampWindowSeconds - 1);
  const stale = verifyWebhook({
    secret,
    timestamp: staleStamp,
    body,
    signature: signatureHeaderValue(signWebhook(secret, staleStamp, body)),
    messageId: "msg_stale",
    nowMs: now,
    seen: staleSeen,
  });
  assert.deepEqual(stale, { ok: false, reason: "stale" });
  const recovered = verifyWebhook({
    secret,
    timestamp,
    body,
    signature,
    messageId: "msg_stale",
    nowMs: now,
    seen: staleSeen,
  });
  assert.equal(recovered.ok, true);
  const futureStamp = String(Math.floor(now / 1000) + LIMITS.timestampWindowSeconds + 1);
  const future = verifyWebhook({
    secret,
    timestamp: futureStamp,
    body,
    signature: signatureHeaderValue(signWebhook(secret, futureStamp, body)),
    messageId: "msg_future",
    nowMs: now,
    seen: new Map(),
  });
  assert.deepEqual(future, { ok: false, reason: "stale" });
  const aged = new Map<string, number>([["msg_old", now - LIMITS.replayRetentionSeconds * 1000 - 1]]);
  const forgotten = verifyWebhook({ secret, timestamp, body, signature, messageId: "msg_old", nowMs: now, seen: aged });
  assert.equal(forgotten.ok, true);
  const kept = new Map<string, number>([["msg_keep", now - LIMITS.replayRetentionSeconds * 1000]]);
  const still = verifyWebhook({ secret, timestamp, body, signature, messageId: "msg_keep", nowMs: now, seen: kept });
  assert.deepEqual(still, { ok: false, reason: "replay" });
  const huge = verifyWebhook({
    secret,
    timestamp: "1".repeat(40),
    body,
    signature,
    messageId: "msg_huge",
    nowMs: now,
    seen: new Map(),
  });
  assert.deepEqual(huge, { ok: false, reason: "malformed" });
  const upper = verifyWebhook({
    secret,
    timestamp,
    body,
    signature: signatureHeaderValue(signWebhook(secret, timestamp, body).toUpperCase()),
    messageId: "msg_upper",
    nowMs: now,
    seen: new Map(),
  });
  assert.equal(upper.ok, true);
});

test("stripe mode is one header of t and v1 over the same signed bytes", () => {
  const secret = `whsec_${randomBytes(18).toString("base64url")}`;
  const body = '{"id":"msg_example","body":"alpha"}';
  const now = 1_700_000_000_000;
  const timestamp = String(Math.floor(now / 1000));
  const digest = signWebhook(secret, timestamp, body);
  const header = stripeSignatureHeader(timestamp, digest);
  assert.equal(header, `t=${timestamp},v1=${digest}`);
  assert.equal(header, `t=${timestamp},v1=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`);
  assert.deepEqual(verifyStripeWebhook({ secret, header, body, nowMs: now }), { ok: true });
  const tampered = verifyStripeWebhook({ secret, header, body: `${body} `, nowMs: now });
  assert.equal(tampered.ok, false);
  if (!tampered.ok) assert.equal(tampered.reason, "signature");
  const malformed = verifyStripeWebhook({ secret, header: `v1=${digest}`, body, nowMs: now });
  assert.equal(malformed.ok, false);
  if (!malformed.ok) assert.equal(malformed.reason, "malformed");
  const stale = verifyStripeWebhook({
    secret,
    header,
    body,
    nowMs: now + (LIMITS.timestampWindowSeconds + 1) * 1000,
  });
  assert.equal(stale.ok, false);
  if (!stale.ok) assert.equal(stale.reason, "stale");
});

test("webhook targets reject private addresses and DNS that points at them", async () => {
  assert.equal(addressBlocked("10.1.2.3"), true);
  assert.equal(addressBlocked("169.254.169.254"), true);
  assert.equal(addressBlocked("127.0.0.2"), true);
  assert.equal(addressBlocked("::ffff:169.254.169.254"), true);
  assert.equal(addressBlocked("::ffff:a9fe:a9fe"), true);
  assert.equal(addressBlocked("fc00::1"), true);
  assert.equal(addressBlocked("fe80::1"), true);
  assert.equal(addressBlocked("2002:a9fe:a9fe::"), true);
  assert.equal(addressBlocked("64:ff9b::a9fe:a9fe"), true);
  assert.equal(addressBlocked("2001:0:4136:e378:8000:63bf:3fff:fdd2"), true);
  assert.equal(addressBlocked("1.1.1.1"), false);
  withEnv({ BOTLINE_ALLOW_LOOPBACK_WEBHOOKS: undefined, GITHUB_ACTIONS: undefined }, () => {
    assert.throws(() => validateWebhookUrl("http://127.0.0.1:9/hook"), (error: unknown) => error instanceof HttpError);
    assert.throws(() => validateWebhookUrl("http://localhost:9/hook"), (error: unknown) => error instanceof HttpError);
  });
  process.env.BOTLINE_ALLOW_LOOPBACK_WEBHOOKS = "1";
  assert.equal(validateWebhookUrl("http://127.0.0.1:9/hook").startsWith("http://127.0.0.1:9/hook"), true);
  assert.throws(() => validateWebhookUrl("https://2130706433/latest"), (error: unknown) => error instanceof HttpError);
  assert.throws(() => validateWebhookUrl("http://10.0.0.5/hook"), (error: unknown) => error instanceof HttpError);
  assert.throws(() => validateWebhookUrl("https://[::ffff:169.254.169.254]/"), (error: unknown) => error instanceof HttpError);
  assert.throws(() => validateWebhookUrl("https://user:pass@bot.example/hook"), (error: unknown) => error instanceof HttpError);
  assert.throws(() => validateWebhookUrl("http://bot.example/hook"), (error: unknown) => error instanceof HttpError);
  await assert.rejects(
    () => resolveWebhook("https://bot.example/hook", async () => [{ address: "169.254.169.254", family: 4 }]),
    (error: unknown) => error instanceof HttpError,
  );
  await assert.rejects(
    () =>
      resolveWebhook("https://bot.example/hook", async () => [
        { address: "1.1.1.1", family: 4 },
        { address: "10.0.0.1", family: 4 },
      ]),
    (error: unknown) => error instanceof HttpError,
  );
  await assert.rejects(
    () => resolveWebhook("https://bot.example/hook", async () => [{ address: "2002:7f00:1::", family: 6 }]),
    (error: unknown) => error instanceof HttpError,
  );
  const resolved = await resolveWebhook("https://bot.example/hook", async () => [{ address: "1.1.1.1", family: 4 }]);
  assert.equal(resolved.address, "1.1.1.1");
  const local = await resolveWebhook("http://127.0.0.1:9/hook", async () => {
    throw new Error("lookup should not run");
  });
  assert.equal(local.address, "127.0.0.1");
  delete process.env.BOTLINE_ALLOW_LOOPBACK_WEBHOOKS;
});

test("turn cap stores the 20th send and blocks until resume", () => {
  assert.deepEqual(afterSend(0, false), { reject: false, turns: 1, paused: false });
  assert.deepEqual(afterSend(19, false), { reject: false, turns: 20, paused: true });
  assert.equal(afterSend(20, false).reject, true);
  assert.equal(afterSend(0, true).reject, true);
  assert.equal(afterSend(5, true).reject, true);
});

test("message cap counts UTF-8 bytes and contact gates prefer an active row", () => {
  const mark = "😀";
  assert.equal(Buffer.byteLength(mark), 4);
  assert.equal(validateMessageBody(mark.repeat(LIMITS.messageBytes / 4)), mark.repeat(LIMITS.messageBytes / 4));
  assert.throws(
    () => validateMessageBody(`${mark.repeat(LIMITS.messageBytes / 4)}x`),
    (error: unknown) => error instanceof HttpError && error.code === "payload_too_large",
  );
  assert.equal(messageGate([]), "none");
  assert.equal(messageGate(["pending"]), "pending");
  assert.equal(messageGate(["revoked"]), "revoked");
  assert.equal(messageGate(["declined"]), "none");
  assert.equal(messageGate(["active", "revoked"]), "ok");
  assert.equal(messageGate(["pending", "revoked"]), "pending");
  assert.equal(ownerMayDecide(true, "pending"), "ok");
  assert.equal(ownerMayDecide(false, "pending"), "forbidden");
  assert.equal(ownerMayDecide(true, "active"), "conflict");
  assert.equal(projectExceeds(50, 1, false, 50), true);
  assert.equal(projectExceeds(49, 1, false, 50), false);
  assert.equal(projectExceeds(50, 1, true, 50), false);
});
