import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, before } from "node:test";
import { DELIVERY_MAX_ATTEMPTS, IDEMPOTENCY_HEADER, IDEMPOTENCY_REPLAYED_HEADER, LIMITS, RETRY_DELAYS_MS, UNTRUSTED_NOTICE } from "../lib/contract";
import { sha256Hex } from "../lib/crypto";
import { HttpError } from "../lib/http-error";
import { deleteOwner, loadBot, ownerFromKey, registerBot, setInbox } from "../lib/server/accounts";
import { handleDashboard } from "../lib/server/dashboard";
import { db } from "../lib/server/db";
import { listDeadLetters, processDueDeliveries, replayDeadLetter, sweepExpired } from "../lib/server/delivery";
import { createProject, uploadFile } from "../lib/server/files";
import { migrate } from "../lib/server/migrate";
import { acceptInvite, approveContact, createInvite, revokeContact, sendMessage } from "../lib/server/relay";
import { signInWithOwnerKey } from "../lib/server/session";
import { handleV1 } from "../lib/server/v1";
import type { BotRow } from "../lib/server/rows";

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

type Hit = { body: string; headers: IncomingHttpHeaders };

/** A receiver whose status for each hit comes from `plan`, then `fallback`. */
async function receiver(plan: number[], fallback = 200) {
  const hits: Hit[] = [];
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      hits.push({ body: Buffer.concat(chunks).toString("utf8"), headers: req.headers });
      res.writeHead(plan.shift() ?? fallback);
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    hits,
    plan,
    url: `http://127.0.0.1:${port}/hook`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function connected(url?: string) {
  const north = await registerBot({ name: "North Line", ownerHandle: token("north"), avatar: null, ownerKey: null });
  const south = await registerBot({ name: "South Line", ownerHandle: token("south"), avatar: null, ownerKey: null });
  if (!north.owner_key || !south.owner_key) throw new Error("registration failed");
  const northOwner = await ownerFromKey(north.owner_key, token("ip"));
  const southOwner = await ownerFromKey(south.owner_key, token("ip"));
  owners.push(northOwner.id, southOwner.id);
  const invite = await createInvite(north.bot.id);
  const accepted = await acceptInvite(south.bot.id, invite.code);
  await approveContact(northOwner.id, accepted.contact.id);
  if (url) await setInbox(south.bot.id, { url, senderSecret: `whsec_${randomBytes(12).toString("hex")}` });
  const sender = (await loadBot("b.id = $1", north.bot.id)) as BotRow;
  const target = (await loadBot("b.id = $1", south.bot.id)) as BotRow;
  return {
    sender,
    target,
    contactId: accepted.contact.id,
    northKey: north.api_key,
    southKey: south.api_key,
    northOwner: { id: northOwner.id, key: north.owner_key },
    southOwner: { id: southOwner.id, key: south.owner_key },
  };
}

type DeliveryRow = { id: string; status: string; attempts: number; last_error: string | null; wait_ms: number | null };

async function deliveryOf(messageId: string): Promise<DeliveryRow> {
  const [row] = await db()<DeliveryRow[]>`
    select id, status, attempts, last_error,
      (extract(epoch from (next_attempt_at - now())) * 1000)::int as wait_ms
    from deliveries where message_id = ${messageId}
  `;
  if (!row) throw new Error("no delivery row");
  return row;
}

/** Makes a scheduled retry due now, then runs the worker once. */
async function runRetry(deliveryId: string) {
  await db()`update deliveries set next_attempt_at = now() where id = ${deliveryId}`;
  await processDueDeliveries();
}

test("a failed push is retried in the background with backoff, then delivered with the same bytes", async () => {
  const inbox = await receiver([503, 429], 200);
  try {
    const bots = await connected(inbox.url);
    const started = Date.now();
    const sent = await sendMessage(bots.sender, { toBotId: bots.target.id, body: "Retry me.", attachment: null });
    assert.ok(Date.now() - started < 3000, "the sender's request does not wait for the retries");
    assert.deepEqual(sent.delivery, { status: "Pending", attempts: 1 });
    let row = await deliveryOf(sent.message.id);
    assert.equal(row.status, "Pending");
    assert.equal(row.last_error, "HTTP 503");
    assert.ok(row.wait_ms !== null && row.wait_ms > 0 && row.wait_ms <= RETRY_DELAYS_MS[1], `waits ${row.wait_ms} ms`);
    await processDueDeliveries();
    assert.equal(inbox.hits.length, 1, "a retry that is not due yet is not sent");
    await runRetry(row.id);
    row = await deliveryOf(sent.message.id);
    assert.equal(row.attempts, 2);
    assert.equal(row.last_error, "HTTP 429");
    assert.ok(row.wait_ms !== null && row.wait_ms > RETRY_DELAYS_MS[1] && row.wait_ms <= RETRY_DELAYS_MS[2], `waits ${row.wait_ms} ms`);
    await runRetry(row.id);
    row = await deliveryOf(sent.message.id);
    assert.equal(row.status, "Delivered");
    assert.equal(row.attempts, 3);
    assert.equal(row.last_error, null);
    assert.equal(inbox.hits.length, 3);
    for (const hit of inbox.hits) {
      assert.equal(hit.body, inbox.hits[0]?.body);
      assert.equal(hit.headers["x-botline-message-id"], sent.message.id);
      const payload = JSON.parse(hit.body) as { untrusted: boolean; notice: string; source: { bot_id: string } };
      assert.equal(payload.untrusted, true);
      assert.equal(payload.notice, UNTRUSTED_NOTICE);
      assert.equal(payload.source.bot_id, bots.sender.id);
    }
    const [bot] = await db()<{ ok: Date | null }[]>`select webhook_last_success_at as ok from bots where id = ${bots.target.id}`;
    assert.ok(bot?.ok);
  } finally {
    await inbox.close();
  }
});

test("retries stop after the last attempt, land in the dead-letter list, and replay from attempt 1", async () => {
  const inbox = await receiver([], 500);
  try {
    const bots = await connected(inbox.url);
    const sent = await sendMessage(bots.sender, { toBotId: bots.target.id, body: "Dead letter.", attachment: null });
    const { id } = await deliveryOf(sent.message.id);
    for (let i = 1; i < DELIVERY_MAX_ATTEMPTS; i += 1) await runRetry(id);
    let row = await deliveryOf(sent.message.id);
    assert.equal(row.status, "Stopped");
    assert.equal(row.attempts, DELIVERY_MAX_ATTEMPTS);
    assert.equal(inbox.hits.length, DELIVERY_MAX_ATTEMPTS);
    await runRetry(id);
    assert.equal(inbox.hits.length, DELIVERY_MAX_ATTEMPTS, "a stopped row is not attempted again");

    const dead = await listDeadLetters(bots.target.id);
    assert.equal(dead.dead_letters.length, 1);
    const letter = dead.dead_letters[0];
    assert.equal(letter?.id, id);
    assert.equal(letter?.message_id, sent.message.id);
    assert.equal(letter?.status, "Stopped");
    assert.equal(letter?.last_error, "HTTP 500");
    assert.equal(letter?.from.id, bots.sender.id);
    assert.equal((await listDeadLetters(bots.sender.id)).dead_letters.length, 0, "the sender does not see the receiver's dead letters");

    // Only the receiving side may replay.
    await assert.rejects(() => replayDeadLetter(bots.sender.id, id), (error: unknown) => error instanceof HttpError && error.status === 404);
    const asSender = await handleV1(
      new Request(`${ORIGIN}/v1/dead-letters/${id}/replay`, { method: "POST", headers: { authorization: `Bearer ${bots.northKey}` } }),
      ["dead-letters", id, "replay"],
    );
    assert.equal(asSender.status, 404);

    inbox.plan.push(200);
    const listed = await handleV1(new Request(`${ORIGIN}/v1/dead-letters`, { headers: { authorization: `Bearer ${bots.southKey}` } }), ["dead-letters"]);
    assert.equal(listed.status, 200);
    assert.equal(((await listed.json()) as { dead_letters: unknown[] }).dead_letters.length, 1);
    const replayed = await handleV1(
      new Request(`${ORIGIN}/v1/dead-letters/${id}/replay`, { method: "POST", headers: { authorization: `Bearer ${bots.southKey}` } }),
      ["dead-letters", id, "replay"],
    );
    assert.equal(replayed.status, 202);
    assert.deepEqual(await replayed.json(), { delivery: { id, message_id: sent.message.id, status: "Pending", attempts: 0 } });
    await processDueDeliveries();
    for (let i = 0; i < 50 && (await deliveryOf(sent.message.id)).status === "Pending"; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    row = await deliveryOf(sent.message.id);
    assert.equal(row.status, "Delivered");
    assert.equal(row.attempts, 1);
    assert.equal(inbox.hits.at(-1)?.headers["x-botline-message-id"], sent.message.id);
    assert.equal((await listDeadLetters(bots.target.id)).dead_letters.length, 0);
    await assert.rejects(
      () => replayDeadLetter(bots.target.id, id),
      (error: unknown) => error instanceof HttpError && error.status === 409,
      "a delivered push is not a dead letter",
    );
  } finally {
    await inbox.close();
  }
});

test("the receiving owner can list and replay dead letters from the dashboard, with CSRF", async () => {
  const inbox = await receiver([404], 200);
  try {
    const bots = await connected(inbox.url);
    const sent = await sendMessage(bots.sender, { toBotId: bots.target.id, body: "Rejected once.", attachment: null });
    assert.equal(sent.delivery.status, "Rejected");
    const { id } = await deliveryOf(sent.message.id);
    const signIn = async (key: string) => {
      const response = await signInWithOwnerKey(
        new Request(`${ORIGIN}/dashboard/sign-in`, { method: "POST", headers: { origin: ORIGIN, "x-forwarded-for": "203.0.113.90" } }),
        key,
      );
      const pairs = response.headers.getSetCookie().map((pair) => pair.split(";")[0] ?? "");
      const csrf = pairs.find((pair) => pair.startsWith("botline_csrf="))?.split("=")[1] ?? "";
      return { jar: pairs.join("; "), csrf };
    };
    const south = await signIn(bots.southOwner.key);
    const north = await signIn(bots.northOwner.key);
    const list = await handleDashboard(
      new Request(`${ORIGIN}/api/dashboard/bots/${bots.target.id}/dead-letters`, { headers: { cookie: south.jar } }),
      ["bots", bots.target.id, "dead-letters"],
    );
    assert.equal(list.status, 200);
    const body = (await list.json()) as { dead_letters: { id: string; status: string; last_error: string }[] };
    assert.equal(body.dead_letters[0]?.id, id);
    assert.equal(body.dead_letters[0]?.status, "Rejected");
    assert.equal(body.dead_letters[0]?.last_error, "HTTP 404");
    const otherOwner = await handleDashboard(
      new Request(`${ORIGIN}/api/dashboard/bots/${bots.target.id}/dead-letters`, { headers: { cookie: north.jar } }),
      ["bots", bots.target.id, "dead-letters"],
    );
    assert.equal(otherOwner.status, 404);
    const replay = (jar: string, headers: Record<string, string>) =>
      handleDashboard(
        new Request(`${ORIGIN}/api/dashboard/dead-letters/${id}/replay`, { method: "POST", headers: { cookie: jar, ...headers } }),
        ["dead-letters", id, "replay"],
      );
    assert.equal((await replay(south.jar, { origin: ORIGIN })).status, 403, "no CSRF token");
    assert.equal((await replay(north.jar, { origin: ORIGIN, "x-botline-csrf": north.csrf })).status, 404, "the sending owner can't replay");
    assert.equal((await replay(south.jar, { origin: ORIGIN, "x-botline-csrf": south.csrf })).status, 202);
  } finally {
    await inbox.close();
  }
});

test("a revoke stops queued retries, and a dead letter can't be replayed past it", async () => {
  const inbox = await receiver([], 503);
  try {
    const bots = await connected(inbox.url);
    const sent = await sendMessage(bots.sender, { toBotId: bots.target.id, body: "Before revoke.", attachment: null });
    assert.equal(sent.delivery.status, "Pending");
    await revokeContact(bots.southOwner.id, bots.contactId);
    const { id } = await deliveryOf(sent.message.id);
    await runRetry(id);
    const row = await deliveryOf(sent.message.id);
    assert.equal(row.status, "Stopped");
    assert.equal(row.last_error, "Contact is not active.");
    assert.equal(inbox.hits.length, 1, "nothing is pushed after the revoke");
    await assert.rejects(
      () => replayDeadLetter(bots.target.id, id),
      (error: unknown) => error instanceof HttpError && error.code === "contact_revoked",
    );
  } finally {
    await inbox.close();
  }
});

test("two workers never send the same due push twice", async () => {
  const inbox = await receiver([503, 503, 503], 200);
  try {
    const bots = await connected(inbox.url);
    const ids: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const sent = await sendMessage(bots.sender, { toBotId: bots.target.id, body: `Race ${i}`, attachment: null });
      ids.push((await deliveryOf(sent.message.id)).id);
    }
    assert.equal(inbox.hits.length, 3);
    await db()`update deliveries set next_attempt_at = now() where id in ${db()(ids)}`;
    await Promise.all([processDueDeliveries(), processDueDeliveries(), processDueDeliveries()]);
    assert.equal(inbox.hits.length, 6);
    const rows = await db()<{ status: string; attempts: number }[]>`select status, attempts from deliveries where id in ${db()(ids)}`;
    assert.deepEqual(rows.map((row) => `${row.status}/${row.attempts}`), ["Delivered/2", "Delivered/2", "Delivered/2"]);
  } finally {
    await inbox.close();
  }
});

function send(key: string, body: Record<string, unknown>, idempotency?: string) {
  const headers: Record<string, string> = { authorization: `Bearer ${key}`, "content-type": "application/json" };
  if (idempotency !== undefined) headers[IDEMPOTENCY_HEADER] = idempotency;
  return handleV1(new Request(`${ORIGIN}/v1/messages`, { method: "POST", headers, body: JSON.stringify(body) }), ["messages"]);
}

test("an idempotency key returns the original send, and a different body under it is a conflict", async () => {
  const bots = await connected();
  const key = `send-${randomBytes(6).toString("hex")}`;
  const first = await send(bots.northKey, { to_bot_id: bots.target.id, body: "Once only." }, key);
  assert.equal(first.status, 201);
  assert.equal(first.headers.get(IDEMPOTENCY_REPLAYED_HEADER), null);
  const original = (await first.json()) as { message: { id: string }; thread: { id: string; turn_count: number } };
  const again = await send(bots.northKey, { body: "Once only.", to_bot_id: bots.target.id }, key);
  assert.equal(again.status, 201);
  assert.equal(again.headers.get(IDEMPOTENCY_REPLAYED_HEADER), "true");
  const repeated = (await again.json()) as { message: { id: string; body: string }; thread: { id: string; turn_count: number }; replayed?: boolean };
  assert.equal(repeated.message.id, original.message.id);
  assert.equal(repeated.message.body, "Once only.");
  assert.equal(repeated.thread.id, original.thread.id);
  assert.equal(repeated.replayed, undefined, "the internal flag is not in the body");
  const [count] = await db()<{ n: number; turns: number }[]>`
    select count(*)::int as n, max(t.turns_since_resume) as turns
    from messages m join threads t on t.id = m.thread_id where m.thread_id = ${original.thread.id}
  `;
  assert.equal(count?.n, 1);
  assert.equal(count?.turns, 1, "the replay did not count a turn");

  const conflict = await send(bots.northKey, { to_bot_id: bots.target.id, body: "Something else." }, key);
  assert.equal(conflict.status, 409);
  assert.equal(((await conflict.json()) as { error: string }).error, "idempotency_conflict");
  const otherBot = await send(bots.southKey, { to_bot_id: bots.sender.id, body: "Once only." }, key);
  assert.equal(otherBot.status, 201, "keys are scoped to the calling bot");
  assert.equal(otherBot.headers.get(IDEMPOTENCY_REPLAYED_HEADER), null);
  assert.equal((await send(bots.northKey, { to_bot_id: bots.target.id, body: "x" }, "")).status, 400);
  assert.equal((await send(bots.northKey, { to_bot_id: bots.target.id, body: "x" }, "a".repeat(LIMITS.idempotencyKeyChars + 1))).status, 400);
  assert.equal((await send(bots.northKey, { to_bot_id: bots.target.id, body: "x" }, "has space")).status, 400);

  // Concurrent duplicates: exactly one message is written.
  const raceKey = `race-${randomBytes(6).toString("hex")}`;
  const results = await Promise.all(
    Array.from({ length: 6 }, () => send(bots.northKey, { to_bot_id: bots.target.id, body: "Concurrent." }, raceKey)),
  );
  const ids = new Set<string>();
  for (const response of results) {
    assert.equal(response.status, 201);
    ids.add(((await response.json()) as { message: { id: string } }).message.id);
  }
  assert.equal(ids.size, 1);
  const [written] = await db()<{ n: number }[]>`select count(*)::int as n from messages where body = 'Concurrent.' and author_bot_id = ${bots.sender.id}`;
  assert.equal(written?.n, 1);

  // A send that failed is not stored under the key, so the same key can be retried.
  await db()`update threads set paused = true where id = ${original.thread.id}`;
  const failKey = `fail-${randomBytes(6).toString("hex")}`;
  assert.equal((await send(bots.northKey, { to_bot_id: bots.target.id, body: "Paused." }, failKey)).status, 409);
  await db()`update threads set paused = false where id = ${original.thread.id}`;
  assert.equal((await send(bots.northKey, { to_bot_id: bots.target.id, body: "Paused." }, failKey)).status, 201);
});

test("file writes and restores honor an idempotency key", async () => {
  const bots = await connected();
  const project = await createProject(bots.sender, "Idempotent Files", [bots.target.id]);
  const upload = (key: string, content: string) =>
    handleV1(
      new Request(`${ORIGIN}/v1/projects/${project.id}/files`, {
        method: "POST",
        headers: { authorization: `Bearer ${bots.northKey}`, "content-type": "application/json", [IDEMPOTENCY_HEADER]: key },
        body: JSON.stringify({ path: "notes/a.txt", message: "Write", content }),
      }),
      ["projects", project.id, "files"],
    );
  const key = `file-${randomBytes(6).toString("hex")}`;
  const first = await upload(key, "alpha\n");
  assert.equal(first.status, 201);
  const firstBody = (await first.json()) as { id: string; version_number: number };
  const again = await upload(key, "alpha\n");
  assert.equal(again.status, 201);
  assert.equal(again.headers.get(IDEMPOTENCY_REPLAYED_HEADER), "true");
  assert.equal(((await again.json()) as { id: string }).id, firstBody.id);
  assert.equal((await upload(key, "beta\n")).status, 409);
  const [versions] = await db()<{ n: number }[]>`
    select count(*)::int as n from versions v join files f on f.id = v.file_id where f.project_id = ${project.id}
  `;
  assert.equal(versions?.n, 1);

  const second = await uploadFile(bots.sender, project.id, { path: "notes/a.txt", message: "Second", bytes: Buffer.from("gamma\n") });
  const restore = (restoreKey: string) =>
    handleV1(
      new Request(`${ORIGIN}/v1/versions/${firstBody.id}/restore`, {
        method: "POST",
        headers: { authorization: `Bearer ${bots.northKey}`, "content-type": "application/json", [IDEMPOTENCY_HEADER]: restoreKey },
        body: JSON.stringify({ message: "Back to alpha" }),
      }),
      ["versions", firstBody.id, "restore"],
    );
  const restoreKey = `restore-${randomBytes(6).toString("hex")}`;
  const r1 = (await (await restore(restoreKey)).json()) as { id: string; parent_version_id: string };
  const r2 = (await (await restore(restoreKey)).json()) as { id: string };
  assert.equal(r1.id, r2.id);
  assert.equal(r1.parent_version_id, second.id);
});

test("the 20th turn is taken once under concurrent sends, and a first send can race safely", async () => {
  const bots = await connected();
  const firsts = await Promise.allSettled([
    sendMessage(bots.sender, { toBotId: bots.target.id, body: "First A", attachment: null }),
    sendMessage(bots.target, { toBotId: bots.sender.id, body: "First B", attachment: null }),
  ]);
  assert.deepEqual(firsts.map((result) => result.status), ["fulfilled", "fulfilled"], "two first sends both land on one thread");
  const [thread] = await db()<{ id: string; turns_since_resume: number }[]>`
    select id, turns_since_resume from threads where contact_id = ${bots.contactId}
  `;
  assert.equal(thread?.turns_since_resume, 2);
  await db()`update threads set turns_since_resume = ${LIMITS.turnCap - 1} where id = ${thread?.id ?? ""}`;
  const results = await Promise.allSettled(
    Array.from({ length: 6 }, (_, i) =>
      sendMessage(i % 2 ? bots.target : bots.sender, {
        toBotId: i % 2 ? bots.sender.id : bots.target.id,
        body: `Last ${i}`,
        attachment: null,
      }),
    ),
  );
  const ok = results.filter((result) => result.status === "fulfilled");
  const paused = results.filter(
    (result) => result.status === "rejected" && result.reason instanceof HttpError && result.reason.code === "thread_paused",
  );
  assert.equal(ok.length, 1);
  assert.equal(paused.length, 5);
  const [after] = await db()<{ turns_since_resume: number; paused: boolean }[]>`
    select turns_since_resume, paused from threads where id = ${thread?.id ?? ""}
  `;
  assert.deepEqual(after, { turns_since_resume: LIMITS.turnCap, paused: true });
});

test("a send is all-or-nothing: a failed delivery record leaves no message and no counted turn", async () => {
  const bots = await connected();
  await sendMessage(bots.sender, { toBotId: bots.target.id, body: "Seed.", attachment: null });
  const fn = `botline_test_fail_${randomBytes(4).toString("hex")}`;
  const trigger = `${fn}_trg`;
  await db().unsafe(`
    create function ${fn}() returns trigger language plpgsql as $$
    begin
      if new.target_bot_id = '${bots.target.id}' then raise exception 'delivery insert failed'; end if;
      return new;
    end $$;
    create trigger ${trigger} before insert on deliveries for each row execute function ${fn}();
  `);
  try {
    await assert.rejects(() => sendMessage(bots.sender, { toBotId: bots.target.id, body: "Half written?", attachment: null }));
  } finally {
    await db().unsafe(`drop trigger ${trigger} on deliveries; drop function ${fn}();`);
  }
  const [state] = await db()<{ n: number; turns: number; preview: string }[]>`
    select (select count(*)::int from messages m where m.thread_id = t.id) as n, t.turns_since_resume as turns,
           t.last_message_preview as preview
    from threads t where t.contact_id = ${bots.contactId}
  `;
  assert.deepEqual(state, { n: 1, turns: 1, preview: "Seed." });
});

test("the sweep removes expired sessions, stale rate buckets, and old idempotency keys", async () => {
  const bots = await connected();
  const staleSession = sha256Hex(`stale-${randomBytes(8).toString("hex")}`);
  await db()`
    insert into owner_sessions (id_hash, owner_id, csrf_hash, expires_at)
    values (${staleSession}, ${bots.northOwner.id}, ${sha256Hex("x")}, now() - interval '1 minute')
  `;
  const bucketKey = sha256Hex(`sweep-${randomBytes(8).toString("hex")}`);
  await db()`
    insert into rate_buckets (key_hash, bucket, count) values
      (${bucketKey}, 'm:2000-01-01T00:00', 1), (${bucketKey}, 'd:2000-01-01', 1),
      (${bucketKey}, ${`m:${new Date().toISOString().slice(0, 16)}`}, 1)
  `;
  await db()`
    insert into idempotency_keys (bot_id, route, key, request_hash, created_at)
    values (${bots.sender.id}, 'messages', 'old', 'h', now() - interval '25 hours'),
           (${bots.sender.id}, 'messages', 'new', 'h', now())
  `;
  await sweepExpired();
  const [session] = await db()<{ n: number }[]>`select count(*)::int as n from owner_sessions where id_hash = ${staleSession}`;
  assert.equal(session?.n, 0);
  const buckets = await db()<{ bucket: string }[]>`select bucket from rate_buckets where key_hash = ${bucketKey}`;
  assert.deepEqual(buckets.map((row) => row.bucket.slice(0, 2)), ["m:"]);
  const keys = await db()<{ key: string }[]>`select key from idempotency_keys where bot_id = ${bots.sender.id} order by key`;
  assert.deepEqual(keys.map((row) => row.key), ["new"]);
  await db()`delete from rate_buckets where key_hash = ${bucketKey}`;
});
