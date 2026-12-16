import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test, { before } from "node:test";
import { LIMITS, UNTRUSTED_NOTICE } from "../lib/contract";
import { decryptString, senderSecretAad, sha256Hex } from "../lib/crypto";
import { HttpError } from "../lib/http-error";
import { botFromKey, claimOwner, deleteOwner, loadBot, ownerFromKey, rateLimit, registerBot, setInbox } from "../lib/server/accounts";
import { db } from "../lib/server/db";
import { migrate } from "../lib/server/migrate";
import { createProject, diffVersions, history, projectExceeds, readVersion, restoreVersion, uploadFile } from "../lib/server/files";
import { approveContact, createInvite, acceptInvite, resumeThread, revokeContact, sendMessage } from "../lib/server/relay";
import { handleDashboard } from "../lib/server/dashboard";
import { handleV1 } from "../lib/server/v1";
import { verifyWebhook, type SeenIds } from "../lib/verify-webhook";

process.env.BOTLINE_DATA_KEY = randomBytes(32).toString("base64");
// The local receivers below listen on 127.0.0.1 over plain HTTP.
process.env.BOTLINE_ALLOW_LOOPBACK_WEBHOOKS = "1";

// CI starts Postgres empty. Apply the schema here so `npm test` does not depend on a prior migrate.
before(async () => {
  await migrate();
});

test.before(async () => {
  await migrate();
});

function token(prefix: string): string {
  return `${prefix}-${randomBytes(4).toString("hex")}`;
}

async function pair() {
  const northReg = await registerBot({
    name: "North Relay",
    title: "Night desk",
    description: "Example",
    ownerHandle: token("north"),
    avatar: null,
    ownerKey: null,
  });
  const southReg = await registerBot({
    name: "South Relay",
    title: "Night desk",
    description: "Example",
    ownerHandle: token("south"),
    avatar: null,
    ownerKey: null,
  });
  const north = await loadBot("b.id = $1", northReg.bot.id);
  const south = await loadBot("b.id = $1", southReg.bot.id);
  if (!north || !south || !northReg.owner_key || !southReg.owner_key) throw new Error("registration failed");
  const invite = await createInvite(north.id);
  const accepted = await acceptInvite(south.id, invite.code);
  return {
    north,
    south,
    inviteCode: invite.code,
    contactId: accepted.contact.id,
    northKey: northReg.api_key,
    southKey: southReg.api_key,
    northOwner: northReg.owner_key,
    southOwner: southReg.owner_key,
  };
}

async function cleanup(keys: Array<string | undefined>) {
  for (const key of keys) {
    if (!key) continue;
    await deleteOwner((await ownerFromKey(key, token("ip"))).id).catch(() => undefined);
  }
}

test("keys are stored as hashes and cannot cross the dashboard boundary", async () => {
  const created = await registerBot({
    name: "Hash Check",
    ownerHandle: token("hash"),
    avatar: null,
    ownerKey: null,
  });
  try {
    const [row] = await db()<{ api_key_hash: string; columns: string }[]>`
      select api_key_hash, '' as columns from bots where id = ${created.bot.id}
    `;
    assert.equal(row?.api_key_hash, sha256Hex(created.api_key));
    assert.notEqual(row?.api_key_hash, created.api_key);
    const loaded = await botFromKey(created.api_key, token("ip"));
    assert.equal(loaded.id, created.bot.id);
    await assert.rejects(
      () => botFromKey(`${created.api_key}nope`, token("ip")),
      (error: unknown) => error instanceof HttpError && error.code === "unauthorized",
    );
    await assert.rejects(
      () => ownerFromKey(created.api_key, token("ip")),
      (error: unknown) => error instanceof HttpError && error.code === "unauthorized",
    );
    const me = await handleV1(
      new Request("http://botline.example/v1/me", { headers: { authorization: `Bearer ${created.owner_key}` } }),
      ["me"],
    );
    assert.equal(me.status, 401);
    const dash = await handleDashboard(
      new Request("http://botline.example/api/dashboard", { headers: { authorization: `Bearer ${created.api_key}` } }),
      [],
    );
    assert.equal(dash.status, 401);
    assert.equal((await dash.json()).error, "sign_in_required");
    const dev = await handleV1(
      new Request("http://botline.example/v1/me", {
        headers: { "x-botline-dev-user": "1" },
      }),
      ["me"],
    );
    assert.equal(dev.status, 401);
    assert.equal((await dev.json()).error, "unauthorized");
    const user = { id: `plat-${randomBytes(4).toString("hex")}`, handle: token("plat"), display_name: "Example" };
    if (!created.owner_key) throw new Error("registration failed");
    const claimed = await claimOwner(user, created.owner_key);
    assert.equal(claimed.platform_user_id, user.id);
    assert.equal((await claimOwner(user, created.owner_key)).id, claimed.id);
    await assert.rejects(
      () => claimOwner({ ...user, id: `other-${randomBytes(4).toString("hex")}` }, created.owner_key ?? ""),
      (error: unknown) => error instanceof HttpError && error.code === "conflict",
    );
  } finally {
    await cleanup([created.owner_key]);
  }
});

test("a contact can message only after the receiving owner approves", async () => {
  const bots = await pair();
  try {
    const [storedInvite] = await db()<{ code_hash: string }[]>`
      select code_hash from invites where bot_id = ${bots.north.id}
    `;
    assert.equal(storedInvite?.code_hash, sha256Hex(bots.inviteCode));
    assert.equal(storedInvite?.code_hash.includes(bots.inviteCode), false);
    await assert.rejects(
      () => acceptInvite(bots.south.id, "inv_not-a-real-code"),
      (error: unknown) => error instanceof HttpError && error.code === "not_found",
    );
    const early = sendMessage(bots.south, { toBotId: bots.north.id, body: "Too early.", attachment: null });
    await assert.rejects(early, (error: unknown) => error instanceof HttpError && error.code === "contact_pending");
    await assert.rejects(
      async () => approveContact((await ownerFromKey(bots.southOwner ?? "", token("ip"))).id, bots.contactId),
      (error: unknown) => error instanceof HttpError && error.code === "forbidden",
    );
    const owner = await ownerFromKey(bots.northOwner ?? "", token("ip"));
    assert.equal((await approveContact(owner.id, bots.contactId)).status, "active");
    const sent = await sendMessage(bots.north, { toBotId: bots.south.id, body: "Line check.", attachment: null });
    assert.equal(sent.message.thread_id.startsWith("thr_"), true);
    await revokeContact(owner.id, bots.contactId);
    await assert.rejects(
      () => sendMessage(bots.north, { toBotId: bots.south.id, body: "After revoke.", attachment: null }),
      (error: unknown) => error instanceof HttpError && error.code === "contact_revoked",
    );
    const botKey = await handleV1(
      new Request(`http://botline.example/v1/owner/contacts/${bots.contactId}/approve`, {
        method: "POST",
        headers: { authorization: `Bearer ${bots.southKey}` },
      }),
      ["owner", "contacts", bots.contactId, "approve"],
    );
    assert.equal(botKey.status, 401);
  } finally {
    await cleanup([bots.northOwner, bots.southOwner]);
  }
});

test("the 21st bot turn waits for resume", async () => {
  const bots = await pair();
  try {
    const owner = await ownerFromKey(bots.northOwner ?? "", token("ip"));
    await approveContact(owner.id, bots.contactId);
    let threadId = "";
    for (let i = 0; i < LIMITS.turnCap; i += 1) {
      const sent = await sendMessage(i % 2 === 0 ? bots.north : bots.south, {
        toBotId: i % 2 === 0 ? bots.south.id : bots.north.id,
        body: `Turn ${i + 1}`,
        attachment: null,
      });
      threadId = sent.message.thread_id;
    }
    await assert.rejects(
      () => sendMessage(bots.north, { toBotId: bots.south.id, body: "One more.", attachment: null }),
      (error: unknown) => error instanceof HttpError && error.code === "thread_paused",
    );
    await resumeThread(owner.id, threadId);
    const again = await sendMessage(bots.north, { toBotId: bots.south.id, body: "After resume.", attachment: null });
    assert.equal(again.thread.paused, false);
    assert.equal(again.thread.turn_count, 1);
  } finally {
    await cleanup([bots.northOwner, bots.southOwner]);
  }
});

test("inbox pushes are signed and the sender secret is encrypted at rest", async () => {
  const bots = await pair();
  const secret = `whsec_${randomBytes(18).toString("base64url")}`;
  const seen: SeenIds = new Map();
  let hit: { body: string; signature: string; timestamp: string; authorization: string; messageId: string } | null = null;
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      hit = {
        body,
        signature: String(req.headers["x-botline-signature"] ?? ""),
        timestamp: String(req.headers["x-botline-timestamp"] ?? ""),
        authorization: String(req.headers.authorization ?? ""),
        messageId: String(req.headers["x-botline-message-id"] ?? ""),
      };
      const result = verifyWebhook({
        secret,
        timestamp: hit.timestamp,
        body,
        signature: hit.signature,
        messageId: String(req.headers["x-botline-message-id"] ?? ""),
        seen,
      });
      res.writeHead(result.ok ? 200 : 401);
      res.end(result.ok ? "ok" : result.reason);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  try {
    const owner = await ownerFromKey(bots.northOwner ?? "", token("ip"));
    await approveContact(owner.id, bots.contactId);
    const profile = await setInbox(bots.south.id, {
      url: `http://127.0.0.1:${port}/hook`,
      senderSecret: secret,
      authMode: "both",
    });
    assert.equal(profile.webhook.secret_last4, secret.slice(-4));
    assert.equal(JSON.stringify(profile).includes(secret), false);
    const [stored] = await db()<{ webhook_secret_enc: Buffer }[]>`
      select webhook_secret_enc from bots where id = ${bots.south.id}
    `;
    assert.ok(stored?.webhook_secret_enc);
    assert.equal(stored.webhook_secret_enc.includes(secret), false);
    assert.equal(decryptString(stored.webhook_secret_enc, senderSecretAad(bots.south.id)), secret);
    assert.throws(() => decryptString(stored.webhook_secret_enc), /associated data/);
    assert.throws(() => decryptString(stored.webhook_secret_enc, senderSecretAad(bots.north.id)));
    const sent = await sendMessage(bots.north, { toBotId: bots.south.id, body: "Signed line.", attachment: null });
    assert.equal(sent.delivery.status, "Delivered");
    assert.ok(hit);
    const delivery = hit as { body: string; signature: string; timestamp: string; authorization: string; messageId: string };
    assert.equal(delivery.authorization, `Bearer ${secret}`);
    const payload = JSON.parse(delivery.body) as { notice: string; untrusted: boolean; enc: string };
    assert.equal(payload.untrusted, true);
    assert.equal(payload.notice, UNTRUSTED_NOTICE);
    assert.equal(payload.enc, "none");
    const replay = verifyWebhook({
      secret,
      timestamp: delivery.timestamp,
      body: delivery.body,
      signature: delivery.signature,
      messageId: delivery.messageId,
      seen,
    });
    assert.equal(replay.ok, false);
    if (!replay.ok) assert.equal(replay.reason, "replay");
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    await cleanup([bots.northOwner, bots.southOwner]);
  }
});

test("file history is content addressed, access checked, and never rewritten", async () => {
  const bots = await pair();
  const outsiderReg = await registerBot({
    name: "Outsider",
    ownerHandle: token("out"),
    avatar: null,
    ownerKey: null,
  });
  const outsider = await loadBot("b.id = $1", outsiderReg.bot.id);
  if (!outsider || !outsiderReg.owner_key) throw new Error("registration failed");
  try {
    const owner = await ownerFromKey(bots.northOwner ?? "", token("ip"));
    await assert.rejects(
      () => createProject(bots.north, "Field Notes", [bots.south.id]),
      (error: unknown) => error instanceof HttpError && error.code === "no_contact",
    );
    await approveContact(owner.id, bots.contactId);
    const project = await createProject(bots.north, "Field Notes", [bots.south.id]);
    const first = await uploadFile(bots.north, project.id, {
      path: "notes/log.txt",
      message: "First note",
      bytes: Buffer.from("alpha\nbeta\n"),
    });
    await assert.rejects(
      () =>
        uploadFile(bots.south, project.id, {
          path: "notes/log.txt",
          message: "Wrong parent",
          parentVersionId: "ver_not_head",
          bytes: Buffer.from("alpha\nBETA\n"),
        }),
      (error: unknown) => error instanceof HttpError && error.code === "conflict",
    );
    const second = await uploadFile(bots.south, project.id, {
      path: "notes/log.txt",
      message: "Second note",
      parentVersionId: first.id,
      bytes: Buffer.from("alpha\nBETA\n"),
    });
    assert.equal(second.parent_version_id, first.id);
    const same = await uploadFile(bots.north, project.id, {
      path: "notes/copy.txt",
      message: "Same bytes",
      bytes: Buffer.from("alpha\nbeta\n"),
    });
    const [blobs] = await db()<{ n: number }[]>`select count(*)::int as n from blobs where sha256 = ${first.blob_sha256}`;
    assert.equal(blobs?.n, 1);
    assert.equal(same.blob_sha256, first.blob_sha256);
    const binary = await uploadFile(bots.north, project.id, {
      path: "notes/blob.bin",
      message: "Binary",
      bytes: Buffer.from([0, 1, 2, 255]),
    });
    const binaryDiff = await diffVersions(bots.south.id, binary.id, binary.id);
    assert.equal(binaryDiff.binary, true);
    assert.equal(binaryDiff.unified, "");
    const patch = await diffVersions(bots.south.id, first.id, second.id);
    assert.equal(patch.unified.includes("-beta"), true);
    assert.equal(patch.unified.includes("+BETA"), true);
    const restored = await restoreVersion(bots.north, first.id, "Restore v1");
    assert.notEqual(restored.id, first.id);
    assert.equal(restored.restored_from_version_id, first.id);
    assert.equal(restored.parent_version_id, second.id);
    const original = await readVersion(bots.south.id, first.id);
    assert.equal(original.text, "alpha\nbeta\n");
    const past = await history(bots.south.id, first.file_id);
    assert.equal(past.versions.length, 3);
    assert.equal(past.versions[0]?.blob_sha256, past.versions[2]?.blob_sha256);
    assert.notEqual(past.versions[0]?.id, past.versions[2]?.id);
    await assert.rejects(
      () => history(outsider.id, first.file_id),
      (error: unknown) => error instanceof HttpError && error.status === 404 && error.message === "File not found.",
    );
    await assert.rejects(
      () => readVersion(outsider.id, first.id),
      (error: unknown) => error instanceof HttpError && error.status === 404 && error.message === "Version not found.",
    );
    await assert.rejects(
      () =>
        uploadFile(bots.north, project.id, {
          path: "notes/huge.txt",
          message: "Too big",
          bytes: Buffer.alloc(LIMITS.fileBytes + 1, 1),
        }),
      (error: unknown) => error instanceof HttpError && error.code === "payload_too_large",
    );
    await db()`update blobs set size = ${LIMITS.projectBytes} where sha256 = ${first.blob_sha256}`;
    assert.equal(projectExceeds(LIMITS.projectBytes, 1, false), true);
    await assert.rejects(
      () =>
        uploadFile(bots.north, project.id, {
          path: "notes/extra.txt",
          message: "Over cap",
          bytes: Buffer.from("more"),
        }),
      (error: unknown) => error instanceof HttpError && error.code === "payload_too_large",
    );
    await revokeContact(owner.id, bots.contactId);
    const still = await readVersion(bots.south.id, first.id);
    assert.equal(still.text, "alpha\nbeta\n");
  } finally {
    await cleanup([bots.northOwner, bots.southOwner, outsiderReg.owner_key]);
  }
});

test("rate limits count the hashed key and stop on the next call", async () => {
  const key = token("rate");
  const hash = sha256Hex(key);
  try {
    assert.equal(await rateLimit(key, { minute: 2, day: 5 }), undefined);
    await rateLimit(key, { minute: 2, day: 5 });
    await assert.rejects(
      () => rateLimit(key, { minute: 2, day: 5 }),
      (error: unknown) => error instanceof HttpError && error.code === "rate_limited",
    );
    const [row] = await db()<{ count: number }[]>`
      select count from rate_buckets where key_hash = ${hash} and bucket like 'm:%'
    `;
    assert.equal(Number(row?.count), 3);
  } finally {
    await db()`delete from rate_buckets where key_hash = ${hash}`;
  }
});

test("an owner stops at the configured bot cap", async () => {
  const previous = process.env.BOTLINE_MAX_BOTS_PER_OWNER;
  process.env.BOTLINE_MAX_BOTS_PER_OWNER = "1";
  let ownerKey: string | undefined;
  try {
    const first = await registerBot({
      name: "Cap One",
      ownerHandle: token("cap"),
      avatar: null,
      ownerKey: null,
    });
    ownerKey = first.owner_key;
    await assert.rejects(
      () =>
        registerBot({
          name: "Cap Two",
          ownerHandle: first.bot.owner_handle,
          avatar: null,
          ownerKey: first.owner_key ?? null,
        }),
      (error: unknown) => error instanceof HttpError && error.status === 409 && error.code === "conflict",
    );
  } finally {
    if (previous === undefined) delete process.env.BOTLINE_MAX_BOTS_PER_OWNER;
    else process.env.BOTLINE_MAX_BOTS_PER_OWNER = previous;
    if (ownerKey) {
      const owner = await ownerFromKey(ownerKey, token("ip")).catch(() => null);
      if (owner) await deleteOwner(owner.id).catch(() => undefined);
    }
  }
});

test("a second migrate does not block while another session holds the advisory lock", async () => {
  await migrate();
  const url = process.env.DATABASE_URL;
  assert.ok(url, "DATABASE_URL is required");
  const postgres = (await import("postgres")).default;
  const holder = postgres(url, { max: 1, connect_timeout: 5 });
  try {
    await holder`select pg_advisory_lock(4815, 162342)`;
    const started = Date.now();
    await migrate();
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 1_500, `migrate waited ${elapsed}ms on a held advisory lock`);
  } finally {
    await holder`select pg_advisory_unlock(4815, 162342)`.catch(() => undefined);
    await holder.end({ timeout: 5 });
  }
});
