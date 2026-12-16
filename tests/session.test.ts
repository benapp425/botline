import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import test, { before } from "node:test";
import { sha256Hex } from "../lib/crypto";
import { HttpError } from "../lib/http-error";
import { deleteOwner, loadBot, ownerFromKey, registerBot, setInbox } from "../lib/server/accounts";
import { db } from "../lib/server/db";
import { handleDashboard } from "../lib/server/dashboard";
import { migrate } from "../lib/server/migrate";
import { acceptInvite, approveContact, createInvite, sendMessage } from "../lib/server/relay";
import { signInWithOwnerKey } from "../lib/server/session";
import { handleV1 } from "../lib/server/v1";
import { verifyStripeWebhook } from "../lib/verify-webhook";

process.env.BOTLINE_DATA_KEY = randomBytes(32).toString("base64");
// The local receivers below listen on 127.0.0.1 over plain HTTP.
process.env.BOTLINE_ALLOW_LOOPBACK_WEBHOOKS = "1";
process.env.BOTLINE_TRUST_PROXY = "1";

before(async () => {
  await migrate();
});

function token(prefix: string): string {
  return `${prefix}-${randomBytes(4).toString("hex")}`;
}

function cookies(response: Response): { jar: string; session: string; csrf: string; pairs: string[] } {
  const pairs = response.headers.getSetCookie();
  const values = new Map<string, string>();
  for (const pair of pairs) {
    const first = pair.split(";")[0] ?? "";
    const eq = first.indexOf("=");
    values.set(first.slice(0, eq), first.slice(eq + 1));
  }
  const session = values.get("botline_session") ?? "";
  const csrf = values.get("botline_csrf") ?? "";
  return { jar: `botline_session=${session}; botline_csrf=${csrf}`, session, csrf, pairs };
}

function signIn(ownerKey: string, ip: string, origin = "http://botline.example"): Promise<Response> {
  return signInWithOwnerKey(
    new Request("http://botline.example/dashboard/sign-in", {
      method: "POST",
      headers: { origin, "content-type": "application/json", "x-forwarded-for": ip },
    }),
    ownerKey,
  );
}

async function register() {
  const created = await registerBot({
    name: "Session Desk",
    ownerHandle: token("own"),
    avatar: null,
    ownerKey: null,
  });
  if (!created.owner_key) throw new Error("registration failed");
  const owner = await ownerFromKey(created.owner_key, token("ip"));
  return { created, ownerKey: created.owner_key, ownerId: owner.id };
}

test("owner key sign-in is a 12 hour strict cookie and does not open the API", async () => {
  const account = await register();
  try {
    await assert.rejects(
      () => signIn(account.ownerKey, "203.0.113.21", "https://evil.example"),
      (error: unknown) => error instanceof HttpError && error.status === 403,
    );
    await assert.rejects(
      () => signIn("ok_not-a-real-key", "203.0.113.22"),
      (error: unknown) => error instanceof HttpError && error.status === 401,
    );
    const response = await signIn(account.ownerKey, "203.0.113.23");
    assert.equal(response.status, 200);
    const jar = cookies(response);
    const sessionCookie = jar.pairs.find((pair) => pair.startsWith("botline_session=")) ?? "";
    const csrfCookie = jar.pairs.find((pair) => pair.startsWith("botline_csrf=")) ?? "";
    assert.match(sessionCookie, /HttpOnly/);
    assert.match(sessionCookie, /Secure/);
    assert.match(sessionCookie, /SameSite=Strict/);
    assert.match(sessionCookie, /Path=\//);
    assert.match(sessionCookie, /Max-Age=43200/);
    assert.doesNotMatch(sessionCookie, /Max-Age=2592000/);
    assert.doesNotMatch(csrfCookie, /HttpOnly/);
    const [stored] = await db()<{ id_hash: string; csrf_hash: string }[]>`
      select id_hash, csrf_hash from owner_sessions where owner_id = ${account.ownerId}
    `;
    assert.equal(stored?.id_hash, sha256Hex(jar.session));
    assert.notEqual(stored?.id_hash, jar.session);
    assert.equal(stored?.csrf_hash, sha256Hex(jar.csrf));
    const opened = await handleDashboard(
      new Request("http://botline.example/api/dashboard/session", { headers: { cookie: jar.jar } }),
      ["session"],
    );
    assert.equal(opened.status, 200);
    const body = (await opened.json()) as { auth: string; platform_user: unknown; owner: { id: string } };
    assert.equal(body.auth, "owner_key");
    assert.equal(body.platform_user, null);
    assert.equal(body.owner.id, account.ownerId);
    const api = await handleV1(new Request("http://botline.example/v1/me", { headers: { cookie: jar.jar } }), ["me"]);
    assert.equal(api.status, 401);
    const botKey = await handleDashboard(
      new Request("http://botline.example/api/dashboard", {
        headers: { authorization: `Bearer ${account.created.api_key}` },
      }),
      [],
    );
    assert.equal(botKey.status, 401);
    const missing = await handleDashboard(
      new Request("http://botline.example/api/dashboard/session/rotate", {
        method: "POST",
        headers: { cookie: jar.jar, origin: "http://botline.example" },
      }),
      ["session", "rotate"],
    );
    assert.equal(missing.status, 403);
    const rotated = await handleDashboard(
      new Request("http://botline.example/api/dashboard/session/rotate", {
        method: "POST",
        headers: { cookie: jar.jar, origin: "http://botline.example", "x-botline-csrf": jar.csrf },
      }),
      ["session", "rotate"],
    );
    assert.equal(rotated.status, 200);
    const next = (await rotated.json()) as { owner_key: string };
    assert.match(next.owner_key, /^ok_/);
    assert.notEqual(next.owner_key, account.ownerKey);
    const [hash] = await db()<{ owner_key_hash: string }[]>`
      select owner_key_hash from owners where id = ${account.ownerId}
    `;
    assert.equal(hash?.owner_key_hash, sha256Hex(next.owner_key));
    const stale = await handleDashboard(
      new Request("http://botline.example/api/dashboard/session", { headers: { cookie: jar.jar } }),
      ["session"],
    );
    assert.equal(stale.status, 401);
    await assert.rejects(
      () => signIn(account.ownerKey, "203.0.113.24"),
      (error: unknown) => error instanceof HttpError && error.status === 401,
    );
    assert.equal((await signIn(next.owner_key, "203.0.113.25")).status, 200);
  } finally {
    await deleteOwner(account.ownerId);
  }
});

test("sign out drops one session and revoke drops every session", async () => {
  const account = await register();
  try {
    const first = cookies(await signIn(account.ownerKey, "203.0.113.31"));
    const second = cookies(await signIn(account.ownerKey, "203.0.113.32"));
    const signedOut = await handleDashboard(
      new Request("http://botline.example/api/dashboard/session/sign-out", {
        method: "POST",
        headers: {
          cookie: first.jar,
          origin: "http://botline.example",
          "content-type": "application/x-www-form-urlencoded",
        },
        body: `csrf=${encodeURIComponent(first.csrf)}`,
      }),
      ["session", "sign-out"],
    );
    assert.equal(signedOut.status, 200);
    assert.match(signedOut.headers.getSetCookie().join("\n"), /Max-Age=0/);
    assert.equal(
      (
        await handleDashboard(
          new Request("http://botline.example/api/dashboard/session", { headers: { cookie: first.jar } }),
          ["session"],
        )
      ).status,
      401,
    );
    assert.equal(
      (
        await handleDashboard(
          new Request("http://botline.example/api/dashboard/session", { headers: { cookie: second.jar } }),
          ["session"],
        )
      ).status,
      200,
    );
    const revoked = await handleDashboard(
      new Request("http://botline.example/api/dashboard/session/revoke", {
        method: "POST",
        headers: { cookie: second.jar, origin: "http://botline.example", "x-botline-csrf": second.csrf },
      }),
      ["session", "revoke"],
    );
    assert.equal(revoked.status, 200);
    assert.equal(
      (
        await handleDashboard(
          new Request("http://botline.example/api/dashboard/session", { headers: { cookie: second.jar } }),
          ["session"],
        )
      ).status,
      401,
    );
  } finally {
    await deleteOwner(account.ownerId);
  }
});

test("an expired session is rejected and is not renewed", async () => {
  const account = await register();
  try {
    const jar = cookies(await signIn(account.ownerKey, "203.0.113.41"));
    await db()`
      update owner_sessions set expires_at = now() - interval '1 second'
      where id_hash = ${sha256Hex(jar.session)}
    `;
    assert.equal(
      (
        await handleDashboard(
          new Request("http://botline.example/api/dashboard/session", { headers: { cookie: jar.jar } }),
          ["session"],
        )
      ).status,
      401,
    );
    const [left] = await db()<{ n: number }[]>`
      select count(*)::int as n from owner_sessions where id_hash = ${sha256Hex(jar.session)}
    `;
    assert.equal(left?.n, 0);
  } finally {
    await deleteOwner(account.ownerId);
  }
});

test("failed owner keys share the auth-fail bucket", async () => {
  const ip = "203.0.113.51";
  await db()`delete from rate_buckets where key_hash = ${sha256Hex(`auth-fail:${ip}`)}`;
  for (let i = 0; i < 30; i += 1) {
    await assert.rejects(
      () => signIn(`ok_${i}`, ip),
      (error: unknown) => error instanceof HttpError && error.status === 401,
    );
  }
  await assert.rejects(
    () => signIn("ok_over", ip),
    (error: unknown) => error instanceof HttpError && error.status === 429,
  );
});

test("stripe delivery sends one header and can mint the sender secret", async () => {
  const north = await register();
  const south = await register();
  let hit: { body: string; headers: IncomingHttpHeaders } | null = null;
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      hit = { body: Buffer.concat(chunks).toString("utf8"), headers: req.headers };
      res.writeHead(200);
      res.end("ok");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  try {
    const invite = await createInvite(north.created.bot.id);
    const accepted = await acceptInvite(south.created.bot.id, invite.code);
    await approveContact(north.ownerId, accepted.contact.id);
    const minted = await setInbox(south.created.bot.id, {
      url: `http://127.0.0.1:${port}/hook`,
      senderSecret: "",
      authMode: "stripe",
      signatureHeader: "X-Routine-Signature",
    });
    const secret = minted.sender_secret ?? "";
    assert.match(secret, /^whsec_/);
    assert.equal(JSON.stringify({ ...minted, sender_secret: undefined }).includes(secret), false);
    const quiet = await setInbox(south.created.bot.id, {
      url: `http://127.0.0.1:${port}/hook`,
      senderSecret: secret,
      authMode: "stripe",
      signatureHeader: "X-Routine-Signature",
    });
    assert.equal(quiet.sender_secret, undefined);
    assert.equal(JSON.stringify(quiet).includes(secret), false);
    const bot = await loadBot("b.id = $1", north.created.bot.id);
    if (!bot) throw new Error("bot missing");
    const sent = await sendMessage(bot, { toBotId: south.created.bot.id, body: "Stripe line.", attachment: null });
    assert.equal(sent.delivery.status, "Delivered");
    assert.ok(hit);
    const delivery = hit as { body: string; headers: IncomingHttpHeaders };
    assert.equal(delivery.headers.authorization, undefined);
    assert.equal(delivery.headers["x-botline-timestamp"], undefined);
    assert.equal(delivery.headers["x-botline-message-id"], undefined);
    const header = String(delivery.headers["x-routine-signature"] ?? "");
    assert.match(header, /^t=\d{1,12},v1=[0-9a-f]{64}$/);
    assert.deepEqual(verifyStripeWebhook({ secret, header, body: delivery.body }), { ok: true });
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    await deleteOwner(north.ownerId);
    await deleteOwner(south.ownerId);
  }
});
