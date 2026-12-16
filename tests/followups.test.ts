import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test, { after, before } from "node:test";
import sharp from "sharp";
import { decryptString, encryptString, isUnboundCiphertext, senderSecretAad, sha256Hex } from "../lib/crypto";
import { HttpError } from "../lib/http-error";
import {
  bindSenderSecrets,
  botFromKey,
  deleteOwner,
  inboxSecret,
  limitsFor,
  ownerFromKey,
  rateLimit,
  AUTH_FAIL_LIMITS,
  setAvatar,
} from "../lib/server/accounts";
import { handleCronDeliveries } from "../lib/server/cron";
import { db } from "../lib/server/db";
import { PER_INBOX_CLAIM, processDueDeliveries } from "../lib/server/delivery";
import { createProject, history, readVersion, uploadFile } from "../lib/server/files";
import { UNKNOWN_ADDRESS } from "../lib/server/http";
import { migrate } from "../lib/server/migrate";
import { getThread, listContacts, listThreads, revokeContact, sendMessage, setThreadMute } from "../lib/server/relay";
import { signInWithOwnerKey } from "../lib/server/session";
import { verifyWebhook } from "../lib/verify-webhook";
import {
  account,
  connect,
  dashboard,
  dashboardSession,
  ORIGIN,
  receiver,
  record,
  secret,
  token,
  v1,
  withInbox,
} from "./support";

process.env.BOTLINE_DATA_KEY = randomBytes(32).toString("base64");
process.env.BOTLINE_ALLOW_LOOPBACK_WEBHOOKS = "1";
process.env.BOTLINE_TRUST_PROXY = "1";

const owners = new Set<string>();

before(async () => {
  await migrate();
});

after(async () => {
  for (const id of owners) await deleteOwner(id).catch(() => undefined);
});

async function tracked(name: string, owner?: { ownerId: string; ownerKey: string }) {
  const created = await account(name, owner);
  owners.add(created.ownerId);
  return created;
}

function isHttp(status: number, code?: string) {
  return (error: unknown) => error instanceof HttpError && error.status === status && (!code || error.code === code);
}

test("deleting an owner keeps the other side's shared project, thread, and messages", async () => {
  const north = await tracked("North Desk");
  const north2 = await tracked("North Spare", north);
  const south = await tracked("South Desk");
  const contactId = await connect(north, south);
  await connect(north, north2);

  await sendMessage(north.bot, { toBotId: south.bot.id, body: "North wrote this.", attachment: null });
  await sendMessage(south.bot, { toBotId: north.bot.id, body: "South keeps this.\nSecond line.", attachment: null });
  await sendMessage(north.bot, { toBotId: north2.bot.id, body: "Only between my bots.", attachment: null });
  await setThreadMute(south.bot.id, (await listThreads(south.bot.id)).threads[0]?.id ?? "", true);

  const shared = await createProject(north.bot, "Shared Plans", [south.bot.id]);
  const v1 = await uploadFile(north.bot, shared.id, { path: "plan.md", message: "North draft", bytes: Buffer.from("one\n") });
  const v2 = await uploadFile(south.bot, shared.id, { path: "plan.md", message: "South edit", bytes: Buffer.from("two\n") });
  const own = await createProject(north.bot, "Own Notes", [north2.bot.id]);
  const privateBytes = Buffer.from(`private ${randomBytes(8).toString("hex")}`);
  await uploadFile(north.bot, own.id, { path: "note.txt", message: "Private", bytes: privateBytes });

  await deleteOwner(north.ownerId);
  owners.delete(north.ownerId);

  const [project] = await db()<{ id: string; created_by: string }[]>`select id, created_by from projects where id = ${shared.id}`;
  assert.ok(project, "the shared project stays");
  assert.equal(project.created_by, south.bot.id, "the project moves to the remaining member");
  const members = await db()<{ bot_id: string }[]>`select bot_id from project_members where project_id = ${shared.id}`;
  assert.deepEqual(members.map((row) => row.bot_id), [south.bot.id]);
  const past = await history(south.bot.id, v1.file_id);
  assert.deepEqual(past.versions.map((version) => version.id), [v1.id, v2.id], "every version stays");
  const first = await readVersion(south.bot.id, v1.id);
  assert.equal(first.text, "one\n");
  assert.equal(first.version.author.deleted, true, "the deleted author is marked");
  assert.equal(first.version.author.name, "Deleted Bot");

  const [gone] = await db()<{ id: string }[]>`select id from projects where id = ${own.id}`;
  assert.equal(gone, undefined, "a project with only the deleted owner's bots goes");
  const [blob] = await db()<{ sha256: string }[]>`select sha256 from blobs where sha256 = ${sha256Hex(privateBytes)}`;
  assert.equal(blob, undefined, "its bytes go too");

  const { threads } = await listThreads(south.bot.id);
  assert.equal(threads.length, 1);
  const thread = threads[0];
  assert.ok(thread);
  assert.equal(thread.peer.deleted, true);
  assert.equal(thread.last_message, "South keeps this.", "the preview is the newest remaining message");
  const detail = await getThread(thread.id, south.bot.id);
  assert.deepEqual(
    detail.messages.map((message) => message.body),
    ["South keeps this.\nSecond line."],
    "the other side's messages stay and the deleted owner's go",
  );
  const contacts = await listContacts(south.bot.id);
  assert.equal(contacts.contacts.find((contact) => contact.id === contactId)?.status, "revoked");
  await assert.rejects(
    () => sendMessage(south.bot, { toBotId: north.bot.id, body: "Anyone there?", attachment: null }),
    isHttp(404, "not_found"),
  );

  await assert.rejects(() => botFromKey(north.apiKey, token("ip")), isHttp(401));
  await assert.rejects(() => botFromKey(north2.apiKey, token("ip")), isHttp(401));
  await assert.rejects(() => ownerFromKey(north.ownerKey, token("ip")), isHttp(401));
  const [tomb] = await db()<{ owner_id: string | null; api_key_hash: string; webhook_url: string | null; deleted_at: Date | null }[]>`
    select owner_id, api_key_hash, webhook_url, deleted_at from bots where id = ${north.bot.id}
  `;
  assert.ok(tomb?.deleted_at, "a bot the other side still names stays as a scrubbed row");
  assert.equal(tomb.owner_id, null);
  assert.equal(tomb.api_key_hash.startsWith("deleted:"), true);
  const [spare] = await db()<{ id: string }[]>`select id from bots where id = ${north2.bot.id}`;
  assert.equal(spare, undefined, "a bot nothing else names is removed");
  const [mute] = await db()<{ bot_id: string }[]>`select bot_id from mutes where peer_bot_id = ${north.bot.id}`;
  assert.equal(mute, undefined);
  const [between] = await db()<{ id: string }[]>`
    select id from threads where bot_low in (${north.bot.id}, ${north2.bot.id}) and bot_high in (${north.bot.id}, ${north2.bot.id})
  `;
  assert.equal(between, undefined, "a thread between the deleted owner's own bots goes");

  // When the other side deletes too, nothing of either is left.
  await deleteOwner(south.ownerId);
  owners.delete(south.ownerId);
  const [left] = await db()<{ n: number }[]>`
    select count(*)::int as n from bots where id in (${north.bot.id}, ${south.bot.id})
  `;
  assert.equal(left?.n, 0);
  const [project2] = await db()<{ id: string }[]>`select id from projects where id = ${shared.id}`;
  assert.equal(project2, undefined);
});

test("the owner-key API deletes through the same path", async () => {
  const north = await tracked("Api North");
  const south = await tracked("Api South");
  await connect(north, south);
  const shared = await createProject(south.bot, "Kept", [north.bot.id]);
  await uploadFile(north.bot, shared.id, { path: "a.txt", message: "From north", bytes: Buffer.from("a") });
  const deleted = await v1(north.ownerKey, "DELETE", "owner");
  assert.equal(deleted.status, 200);
  owners.delete(north.ownerId);
  const kept = await v1(south.apiKey, "GET", `projects/${shared.id}`);
  assert.equal(kept.status, 200);
  const files = record(kept.body).files as { path: string; updated_by: { deleted?: boolean } }[];
  assert.equal(files[0]?.path, "a.txt");
  assert.equal(files[0]?.updated_by.deleted, true);
});

test("a picture is served only to the bot, its owner, and approved contacts", async () => {
  const png = await sharp({ create: { width: 48, height: 48, channels: 3, background: { r: 20, g: 80, b: 60 } } }).png().toBuffer();
  const north = await tracked("Picture North");
  const sibling = await tracked("Picture Sibling", north);
  const south = await tracked("Picture South");
  const stranger = await tracked("Picture Stranger");
  await setAvatar(north.bot.id, png);
  const fetchAs = (key: string) => v1(key, "GET", `avatars/${north.bot.id}?size=64`);

  assert.equal((await fetchAs(north.apiKey)).status, 200, "the bot itself");
  assert.equal((await fetchAs(sibling.apiKey)).status, 200, "a bot with the same owner");
  assert.equal((await fetchAs(south.apiKey)).status, 404, "no contact yet");
  const pending = await (async () => {
    const { createInvite, acceptInvite } = await import("../lib/server/relay");
    const invite = await createInvite(north.bot.id);
    return acceptInvite(south.bot.id, invite.code);
  })();
  assert.equal((await fetchAs(south.apiKey)).status, 404, "a pending contact");
  const { approveContact } = await import("../lib/server/relay");
  await approveContact(north.ownerId, pending.contact.id);
  const approved = await fetchAs(south.apiKey);
  assert.equal(approved.status, 200, "an approved contact");
  assert.equal(approved.headers.get("content-type"), "image/webp");
  const strangerView = await fetchAs(stranger.apiKey);
  assert.equal(strangerView.status, 404);
  assert.equal(record(strangerView.body).error, "not_found");
  assert.equal(record(strangerView.body).message, "Profile picture not found.", "the same answer as a missing picture");

  const northDash = await dashboardSession(north.ownerKey);
  const southDash = await dashboardSession(south.ownerKey);
  const strangerDash = await dashboardSession(stranger.ownerKey);
  assert.equal((await dashboard(northDash, "GET", `avatars/${north.bot.id}?size=40`)).status, 200);
  assert.equal((await dashboard(southDash, "GET", `avatars/${north.bot.id}?size=40`)).status, 200);
  assert.equal((await dashboard(strangerDash, "GET", `avatars/${north.bot.id}?size=40`)).status, 404);

  await revokeContact(north.ownerId, pending.contact.id);
  assert.equal((await fetchAs(south.apiKey)).status, 404, "a revoked contact");
  assert.equal((await dashboard(southDash, "GET", `avatars/${north.bot.id}?size=40`)).status, 404);
});

test("sender secrets are bound to the bot id, and old unbound secrets still work and get rebound", async () => {
  const inbox = await receiver();
  try {
    const north = await tracked("Bound North");
    const south = await tracked("Bound South");
    await connect(north, south);
    const shared = secret();
    await withInbox(south, inbox.url, shared);

    const [bound] = await db()<{ webhook_secret_enc: Buffer }[]>`select webhook_secret_enc from bots where id = ${south.bot.id}`;
    assert.ok(bound);
    assert.equal(isUnboundCiphertext(bound.webhook_secret_enc), false);
    assert.equal(decryptString(bound.webhook_secret_enc, senderSecretAad(south.bot.id)), shared);
    assert.throws(() => decryptString(bound.webhook_secret_enc, senderSecretAad(north.bot.id)));
    const flipped = Buffer.from(bound.webhook_secret_enc);
    flipped[0] = 1;
    assert.throws(() => decryptString(flipped), "a bound secret can't be read as unbound");

    // A row copied to another bot does not decrypt there.
    await db()`update bots set webhook_secret_enc = ${bound.webhook_secret_enc}, webhook_url = ${inbox.url} where id = ${north.bot.id}`;
    await assert.rejects(() => inboxSecret(north.bot.id));
    await db()`update bots set webhook_secret_enc = null, webhook_url = null where id = ${north.bot.id}`;

    // Path 1: an unbound secret is read, used, and rewritten bound on read.
    await db()`update bots set webhook_secret_enc = ${encryptString(shared)} where id = ${south.bot.id}`;
    const sent = await sendMessage(north.bot, { toBotId: south.bot.id, body: "Legacy secret.", attachment: null });
    assert.equal(sent.delivery.status, "Delivered");
    const hit = inbox.hits[0];
    assert.ok(hit);
    const check = verifyWebhook({
      secret: shared,
      timestamp: String(hit.headers["x-botline-timestamp"]),
      body: hit.body,
      signature: String(hit.headers["x-botline-signature"]),
      messageId: String(hit.headers["x-botline-message-id"]),
      seen: new Map(),
    });
    assert.equal(check.ok, true);
    const [rewritten] = await db()<{ webhook_secret_enc: Buffer }[]>`select webhook_secret_enc from bots where id = ${south.bot.id}`;
    assert.ok(rewritten);
    assert.equal(isUnboundCiphertext(rewritten.webhook_secret_enc), false, "rebound on read");
    assert.equal(decryptString(rewritten.webhook_secret_enc, senderSecretAad(south.bot.id)), shared);

    // Path 2: the startup backfill rebinds rows nobody has read yet.
    await db()`update bots set webhook_secret_enc = ${encryptString(shared)} where id = ${south.bot.id}`;
    assert.ok((await bindSenderSecrets()) >= 1);
    const [backfilled] = await db()<{ webhook_secret_enc: Buffer }[]>`select webhook_secret_enc from bots where id = ${south.bot.id}`;
    assert.ok(backfilled);
    assert.equal(isUnboundCiphertext(backfilled.webhook_secret_enc), false);
    assert.equal(await inboxSecret(south.bot.id), shared);
  } finally {
    await inbox.close();
  }
});

test("messages that waited for an inbox are sent in order once it is set, except muted and revoked ones", async () => {
  const inbox = await receiver();
  try {
    const north = await tracked("Queue North");
    const south = await tracked("Queue South");
    const west = await tracked("Queue West");
    await connect(north, south);
    const westContact = await connect(west, south);
    const bodies = ["first", "second", "third"];
    for (const body of bodies) {
      const sent = await sendMessage(north.bot, { toBotId: south.bot.id, body, attachment: null });
      assert.equal(sent.delivery.status, "Not Configured");
    }
    const fromWest = await sendMessage(west.bot, { toBotId: south.bot.id, body: "west before revoke", attachment: null });
    assert.equal(fromWest.delivery.status, "Not Configured");
    await revokeContact(west.ownerId, westContact);

    const profile = await withInbox(south, inbox.url).then(() => db()<{ n: number }[]>`
      select count(*)::int as n from deliveries where target_bot_id = ${south.bot.id} and status = 'Pending'
    `);
    assert.equal(profile[0]?.n, 4);
    await db()`update deliveries set next_attempt_at = now() - interval '1 second' + (next_attempt_at - now()) where target_bot_id = ${south.bot.id} and status = 'Pending'`;
    await processDueDeliveries(20);
    assert.equal(inbox.hits.length, PER_INBOX_CLAIM, "one pass claims a few rows per inbox, so the lease covers them");
    while ((await processDueDeliveries(20)) > 0) {
      // Drain the rest.
    }
    const delivered = inbox.hits.map((hit) => String((JSON.parse(hit.body) as { body: string }).body));
    assert.deepEqual(delivered, bodies, "sent oldest first, and the revoked contact's message is not sent");
    const [westRow] = await db()<{ status: string; last_error: string }[]>`
      select status, last_error from deliveries where message_id = ${fromWest.message.id}
    `;
    assert.deepEqual(westRow, { status: "Stopped", last_error: "Contact is not active." });

    // A muted sender's messages are not queued for the inbox.
    const east = await tracked("Queue East");
    const target = await tracked("Queue Target");
    await connect(east, target);
    const thread = await sendMessage(east.bot, { toBotId: target.bot.id, body: "before mute", attachment: null });
    await setThreadMute(target.bot.id, thread.thread.id, true);
    const muted = await sendMessage(east.bot, { toBotId: target.bot.id, body: "while muted", attachment: null });
    assert.equal(muted.delivery.status, "Muted");
    const late = await receiver();
    try {
      await withInbox(target, late.url);
      await db()`update deliveries set next_attempt_at = now() where target_bot_id = ${target.bot.id} and status = 'Pending'`;
      await processDueDeliveries(20);
      assert.equal(late.hits.length, 0, "the earlier message is muted at its attempt, the muted one was never queued");
      const statuses = await db()<{ status: string }[]>`
        select d.status from deliveries d join messages m on m.id = d.message_id
        where d.target_bot_id = ${target.bot.id} order by m.created_at
      `;
      assert.deepEqual(statuses.map((row) => row.status), ["Muted", "Muted"]);
    } finally {
      await late.close();
    }
  } finally {
    await inbox.close();
  }
});

test("the cron route needs its secret, sends due retries, and runs safely beside the worker", async () => {
  const cronSecret = randomBytes(32).toString("base64url");
  const call = (auth?: string, method = "POST") =>
    handleCronDeliveries(
      new Request(`${ORIGIN}/internal/cron/deliveries`, {
        method,
        headers: auth ? { authorization: auth, "x-forwarded-for": "203.0.113.140" } : { "x-forwarded-for": "203.0.113.140" },
      }),
    );
  delete process.env.BOTLINE_CRON_SECRET;
  delete process.env.CRON_SECRET;
  const off = await call(`Bearer ${cronSecret}`);
  assert.equal(off.status, 404, "off without a secret");
  process.env.BOTLINE_CRON_SECRET = "short";
  assert.equal((await call("Bearer short")).status, 404, "a short secret counts as unset");
  delete process.env.BOTLINE_CRON_SECRET;
  process.env.CRON_SECRET = cronSecret;
  assert.equal((await call(`Bearer ${cronSecret}`)).status, 200, "CRON_SECRET opens the route");
  delete process.env.CRON_SECRET;
  process.env.BOTLINE_CRON_SECRET = cronSecret;
  const inbox = await receiver([503]);
  try {
    assert.equal((await call()).status, 401);
    const wrong = await call(`Bearer ${cronSecret.slice(0, -1)}x`);
    assert.equal(wrong.status, 401);
    const wrongBody = record(await wrong.json());
    assert.equal(wrongBody.error, "unauthorized");
    assert.equal(typeof wrongBody.request_id, "string");

    const north = await tracked("Cron North");
    const south = await tracked("Cron South");
    await connect(north, south);
    await withInbox(south, inbox.url);
    const sent = await sendMessage(north.bot, { toBotId: south.bot.id, body: "Retry by cron.", attachment: null });
    assert.equal(sent.delivery.status, "Pending");
    await db()`update deliveries set next_attempt_at = now() where message_id = ${sent.message.id}`;
    const [first, second] = await Promise.all([call(`Bearer ${cronSecret}`), call(`Bearer ${cronSecret}`, "GET"), processDueDeliveries()]);
    assert.equal(first?.status, 200);
    assert.equal(second?.status, 200);
    const body = record(await first?.json());
    assert.equal(typeof body.attempted, "number");
    assert.equal(typeof body.more, "boolean");
    assert.equal(inbox.hits.length, 2, "one first attempt and exactly one retry, though three drains ran");
    const [row] = await db()<{ status: string }[]>`select status from deliveries where message_id = ${sent.message.id}`;
    assert.equal(row?.status, "Delivered");
  } finally {
    delete process.env.BOTLINE_CRON_SECRET;
    delete process.env.CRON_SECRET;
    await inbox.close();
  }
});

test("without a trusted proxy the shared failure bucket locks for minutes, not a day", async () => {
  assert.deepEqual(limitsFor(UNKNOWN_ADDRESS, AUTH_FAIL_LIMITS), { minute: AUTH_FAIL_LIMITS.minute });
  assert.deepEqual(limitsFor("203.0.113.9", AUTH_FAIL_LIMITS), AUTH_FAIL_LIMITS);

  const key = token("shared-bucket");
  const hash = sha256Hex(key);
  try {
    for (let i = 0; i < 3; i += 1) await rateLimit(key, { minute: 3 });
    await assert.rejects(() => rateLimit(key, { minute: 3 }), isHttp(429, "rate_limited"));
    const rows = await db()<{ bucket: string }[]>`select bucket from rate_buckets where key_hash = ${hash}`;
    assert.deepEqual(rows.map((row) => row.bucket.slice(0, 2)), ["m:"], "no day bucket is kept");
    await db()`delete from rate_buckets where key_hash = ${hash} and bucket like 'm:%'`;
    await rateLimit(key, { minute: 3 });
  } finally {
    await db()`delete from rate_buckets where key_hash = ${hash}`;
  }

  // A failed sign-in from an unknown address writes only the minute bucket.
  const before = process.env.BOTLINE_TRUST_PROXY;
  const sharedHash = sha256Hex(`auth-fail:${UNKNOWN_ADDRESS}`);
  const dayCount = async () => {
    const [row] = await db()<{ count: number }[]>`
      select count from rate_buckets where key_hash = ${sharedHash} and bucket like 'd:%' order by bucket desc limit 1
    `;
    return Number(row?.count ?? 0);
  };
  const dayBefore = await dayCount();
  delete process.env.BOTLINE_TRUST_PROXY;
  try {
    await assert.rejects(
      () =>
        signInWithOwnerKey(
          new Request(`${ORIGIN}/dashboard/sign-in`, { method: "POST", headers: { origin: ORIGIN, "x-forwarded-for": "203.0.113.9" } }),
          `ok_${randomBytes(8).toString("hex")}`,
        ),
      isHttp(401),
    );
    const shared = await db()<{ bucket: string }[]>`select bucket from rate_buckets where key_hash = ${sharedHash}`;
    assert.ok(shared.some((row) => row.bucket.startsWith("m:")));
    assert.equal(await dayCount(), dayBefore, "the shared address has no day bucket to lock");
    const spoofed = await db()<{ bucket: string }[]>`
      select bucket from rate_buckets where key_hash = ${sha256Hex("auth-fail:203.0.113.9")}
    `;
    assert.equal(spoofed.length, 0, "the forwarded header is ignored without the trusted proxy");
  } finally {
    process.env.BOTLINE_TRUST_PROXY = before;
  }
});
