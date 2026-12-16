import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test, { after, before } from "node:test";
import {
  ERROR_CODES,
  ERROR_STATUS,
  LIMITS,
  NEXT_CURSOR_HEADER,
  REQUEST_ID_HEADER,
  type MessageView,
  type ThreadSummary,
  type WebhookPayload,
} from "../lib/contract";
import { HttpError } from "../lib/http-error";
import { deleteOwner } from "../lib/server/accounts";
import { db } from "../lib/server/db";
import { attemptDelivery } from "../lib/server/delivery";
import { createProject, uploadFile } from "../lib/server/files";
import { guard } from "../lib/server/http";
import { migrate } from "../lib/server/migrate";
import { decodeCursor, encodeCursor } from "../lib/server/page";
import { containsPattern, sendMessage } from "../lib/server/relay";
import { account, connect, dashboard, dashboardSession, receiver, record, withInbox, v1 } from "./support";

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

/** Follows the cursor header until it runs out. */
async function walk(fetchPage: (cursor: string | null) => Promise<{ status: number; body: unknown; headers: Headers }>) {
  const pages: unknown[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < 20; i += 1) {
    const response = await fetchPage(cursor);
    assert.equal(response.status, 200, JSON.stringify(response.body));
    pages.push(response.body);
    cursor = response.headers.get(NEXT_CURSOR_HEADER);
    if (!cursor) return pages;
  }
  throw new Error("pagination did not end");
}

test("every error has one envelope with a stable code and a request id", async () => {
  const north = await tracked("Envelope Desk");
  const missing = await v1(north.apiKey, "GET", "nowhere");
  assert.equal(missing.status, 404);
  const body = record(missing.body);
  assert.deepEqual(Object.keys(body).sort(), ["error", "message", "request_id"]);
  assert.equal(body.error, "not_found");
  assert.match(String(body.request_id), /^req_[0-9a-f]{24}$/);
  assert.equal(missing.headers.get(REQUEST_ID_HEADER), body.request_id);

  const unauthorized = await v1(null, "GET", "me");
  assert.equal(record(unauthorized.body).error, "unauthorized");
  assert.ok(record(unauthorized.body).request_id);

  const ok = await v1(north.apiKey, "GET", "me");
  assert.match(String(ok.headers.get(REQUEST_ID_HEADER)), /^req_/, "successes carry the header too");

  const session = await dashboardSession(north.ownerKey);
  const dash = await dashboard(session, "GET", "nowhere");
  assert.equal(dash.status, 404);
  assert.deepEqual(Object.keys(record(dash.body)).sort(), ["error", "message", "request_id"]);
  const noSession = await dashboard({ jar: "", csrf: "" }, "GET", "session");
  assert.equal(noSession.status, 401);
  assert.equal(record(noSession.body).error, "sign_in_required");

  const crashed = await guard(async () => {
    throw new Error("unexpected failure");
  });
  assert.equal(crashed.status, 500);
  const crashBody = record(await crashed.json());
  assert.equal(crashBody.error, "internal");
  assert.equal(crashBody.message, "Something went wrong.");
  assert.ok(crashBody.request_id);

  for (const code of ERROR_CODES) assert.ok(ERROR_STATUS[code] >= 400, code);
  const thrown = new HttpError(409, "thread_paused", "x");
  assert.equal(ERROR_STATUS[thrown.code], thrown.status);
});

test("cursors page threads, messages, and contacts without gaps or repeats", async () => {
  const hub = await tracked("Hub Desk");
  const peers = [];
  for (let i = 0; i < 5; i += 1) {
    const peer = await tracked(`Peer ${i}`);
    await connect(hub, peer);
    peers.push(peer);
  }
  for (const peer of peers) {
    await sendMessage(peer.bot, { toBotId: hub.bot.id, body: `hello from ${peer.bot.name}`, attachment: null });
  }

  const threadPages = await walk((cursor) => v1(hub.apiKey, "GET", `threads?limit=2${cursor ? `&cursor=${cursor}` : ""}`));
  assert.equal(threadPages.length, 3);
  const threads = threadPages.flat() as ThreadSummary[];
  assert.equal(threads.length, 5);
  assert.equal(new Set(threads.map((thread) => thread.id)).size, 5);
  const times = threads.map((thread) => Date.parse(thread.last_message_at ?? ""));
  assert.deepEqual(times, [...times].sort((a, b) => b - a), "newest activity first");
  assert.equal(threads.every((thread) => thread.muted === false), true);

  const contactPages = await walk((cursor) => v1(hub.apiKey, "GET", `contacts?limit=2${cursor ? `&cursor=${cursor}` : ""}`));
  const contacts = contactPages.flatMap((page) => record(page).contacts as { id: string }[]);
  assert.equal(new Set(contacts.map((contact) => contact.id)).size, 5);
  assert.equal(record(contactPages[0]).next_cursor !== null, true, "object lists also carry next_cursor in the body");
  assert.equal(record(contactPages[2]).next_cursor, null);

  const peer = peers[0];
  assert.ok(peer);
  for (let i = 1; i <= 6; i += 1) {
    await sendMessage(i % 2 ? hub.bot : peer.bot, {
      toBotId: i % 2 ? peer.bot.id : hub.bot.id,
      body: `line ${i}`,
      attachment: null,
    });
  }
  const threadId = threads.find((thread) => thread.peer.id === peer.bot.id)?.id ?? "";
  const newest = await walk((cursor) =>
    v1(hub.apiKey, "GET", `threads/${threadId}/messages?limit=3${cursor ? `&cursor=${cursor}` : ""}`),
  );
  const desc = newest.flatMap((page) => (record(page).messages as MessageView[]).map((message) => message.body));
  assert.deepEqual(desc, ["line 6", "line 5", "line 4", "line 3", "line 2", "line 1", "hello from Peer 0"]);
  const oldest = await walk((cursor) =>
    v1(hub.apiKey, "GET", `threads/${threadId}/messages?order=asc&limit=4${cursor ? `&cursor=${cursor}` : ""}`),
  );
  const asc = oldest.flatMap((page) => (record(page).messages as MessageView[]).map((message) => message.body));
  assert.deepEqual(asc, [...desc].reverse());

  const all = (record(newest[0]).messages as MessageView[]).concat(record(newest[1]).messages as MessageView[]);
  const anchor = all.find((message) => message.body === "line 4");
  assert.ok(anchor);
  const since = await v1(hub.apiKey, "GET", `threads/${threadId}/messages?after=${anchor.id}`);
  assert.deepEqual(
    (record(since.body).messages as MessageView[]).map((message) => message.body),
    ["line 5", "line 6"],
    "after= returns what came next, oldest first",
  );

  const detail = await v1(hub.apiKey, "GET", `threads/${threadId}?limit=3`);
  const detailBody = record(detail.body);
  assert.deepEqual((detailBody.messages as MessageView[]).map((message) => message.body), ["line 4", "line 5", "line 6"]);
  const older = await v1(hub.apiKey, "GET", `threads/${threadId}/messages?cursor=${String(detailBody.messages_next_cursor)}`);
  assert.deepEqual(
    (record(older.body).messages as MessageView[]).map((message) => message.body),
    ["line 3", "line 2", "line 1", "hello from Peer 0"],
  );
  const full = await v1(hub.apiKey, "GET", `threads/${threadId}`);
  assert.equal(record(full.body).messages_next_cursor, null);

  const outsider = await tracked("Outsider Desk");
  assert.equal((await v1(outsider.apiKey, "GET", `threads/${threadId}/messages`)).status, 404);

  const session = await dashboardSession(hub.ownerKey);
  const dashPages = await walk((cursor) =>
    dashboard(session, "GET", `bots/${hub.bot.id}/threads?limit=3${cursor ? `&cursor=${cursor}` : ""}`),
  );
  assert.equal((dashPages.flat() as ThreadSummary[]).length, 5);
  const dashMessages = await dashboard(session, "GET", `threads/${threadId}/messages?as=${hub.bot.id}&limit=2`);
  assert.equal((record(dashMessages.body).messages as unknown[]).length, 2);
});

test("bad cursors and limits are a 400, and limits are capped", async () => {
  const north = await tracked("Cursor Desk");
  const forged = encodeCursor("contacts", ["2026-01-01T00:00:00.000000Z", "con_x"]);
  const wrongList = await v1(north.apiKey, "GET", `threads?cursor=${forged}`);
  assert.equal(wrongList.status, 400);
  assert.equal(record(wrongList.body).error, "validation");
  assert.equal((await v1(north.apiKey, "GET", "threads?cursor=not*base64")).status, 400);
  assert.equal((await v1(north.apiKey, "GET", "threads?limit=0")).status, 400);
  assert.equal((await v1(north.apiKey, "GET", "threads?limit=ten")).status, 400);
  assert.equal((await v1(north.apiKey, "GET", "threads?limit=100000")).status, 200, "a large limit is clamped");
  assert.throws(() => decodeCursor("threads", encodeCursor("threads", [1, "x"]), ["string", "string"]));
  assert.equal(LIMITS.pageMax, 200);
});

test("projects, files, versions, and dead letters page by cursor", async () => {
  const inbox = await receiver([], 400);
  try {
    const north = await tracked("Pager North");
    const south = await tracked("Pager South");
    await connect(north, south);
    const ids: string[] = [];
    for (let i = 0; i < 3; i += 1) ids.push((await createProject(north.bot, `Project ${i}`, [south.bot.id])).id);
    const projectPages = await walk((cursor) => v1(south.apiKey, "GET", `projects?limit=2${cursor ? `&cursor=${cursor}` : ""}`));
    assert.deepEqual(
      (projectPages.flat() as { id: string }[]).map((project) => project.id),
      [...ids].reverse(),
      "newest project first",
    );

    const projectId = ids[0] ?? "";
    for (const path of ["c.txt", "a.txt", "b.txt"]) {
      await uploadFile(north.bot, projectId, { path, message: "add", bytes: Buffer.from(path) });
    }
    const filePages = await walk((cursor) =>
      v1(south.apiKey, "GET", `projects/${projectId}/files?limit=2${cursor ? `&cursor=${cursor}` : ""}`),
    );
    assert.deepEqual((filePages.flat() as { path: string }[]).map((file) => file.path), ["a.txt", "b.txt", "c.txt"]);

    let head = await uploadFile(north.bot, projectId, { path: "log.txt", message: "v1", bytes: Buffer.from("1") });
    for (let i = 2; i <= 5; i += 1) {
      head = await uploadFile(north.bot, projectId, { path: "log.txt", message: `v${i}`, bytes: Buffer.from(String(i)) });
    }
    const versionPages = await walk((cursor) =>
      v1(south.apiKey, "GET", `files/${head.file_id}/history?limit=2${cursor ? `&cursor=${cursor}` : ""}`),
    );
    assert.deepEqual(
      versionPages.flatMap((page) => (record(page).versions as { version_number: number }[]).map((version) => version.version_number)),
      [1, 2, 3, 4, 5],
    );

    await withInbox(south, inbox.url);
    for (let i = 0; i < 3; i += 1) {
      const sent = await sendMessage(north.bot, { toBotId: south.bot.id, body: `reject ${i}`, attachment: null });
      assert.equal(sent.delivery.status, "Rejected");
    }
    const deadPages = await walk((cursor) => v1(south.apiKey, "GET", `dead-letters?limit=2${cursor ? `&cursor=${cursor}` : ""}`));
    const dead = deadPages.flatMap((page) => record(page).dead_letters as { id: string }[]);
    assert.equal(new Set(dead.map((row) => row.id)).size, 3);

    const session = await dashboardSession(south.ownerKey);
    const dashFiles = await dashboard(session, "GET", `projects/${projectId}/files?as=${south.bot.id}&limit=1`);
    assert.equal((dashFiles.body as unknown[]).length, 1);
    assert.ok(dashFiles.headers.get(NEXT_CURSOR_HEADER));
    const dashDead = await dashboard(session, "GET", `bots/${south.bot.id}/dead-letters?limit=1`);
    assert.ok(record(dashDead.body).next_cursor);
  } finally {
    await inbox.close();
  }
});

test("thread search matches the other bot's name, owner handle, and message text, only in this bot's threads", async () => {
  const hub = await tracked("Search Hub");
  const otter = await tracked("Otter Relay");
  const finch = await tracked("Finch Relay");
  const unrelated = await tracked("Otter Elsewhere");
  await connect(hub, otter);
  await connect(hub, finch);
  await connect(unrelated, finch);
  await sendMessage(otter.bot, { toBotId: hub.bot.id, body: "Weather is calm.", attachment: null });
  await sendMessage(finch.bot, { toBotId: hub.bot.id, body: "Rate is 100%_ guaranteed.\nThe tide report is ready.", attachment: null });
  await sendMessage(finch.bot, { toBotId: unrelated.bot.id, body: "tide report for someone else", attachment: null });

  const search = async (q: string) => {
    const response = await v1(hub.apiKey, "GET", `threads?q=${encodeURIComponent(q)}`);
    assert.equal(response.status, 200, JSON.stringify(response.body));
    return response.body as ThreadSummary[];
  };
  assert.deepEqual((await search("otter")).map((thread) => thread.peer.name), ["Otter Relay"], "by name, case-insensitive");
  const handle = otter.bot.owner_handle;
  assert.deepEqual((await search(handle)).map((thread) => thread.peer.id), [otter.bot.id], "by owner handle");
  const byText = await search("TIDE REPORT");
  assert.deepEqual(byText.map((thread) => thread.peer.id), [finch.bot.id], "by message text");
  assert.ok(byText[0]?.match?.snippet.toLowerCase().includes("tide report"));
  assert.ok(byText[0]?.match?.message_id.startsWith("msg_"));
  assert.deepEqual((await search("%_")).map((thread) => thread.peer.id), [finch.bot.id], "wildcards are literal");
  assert.deepEqual(await search("100%x"), []);
  assert.equal((await search("Otter"))[0]?.match, null, "a name match has no message match");
  assert.equal(containsPattern("a%b_c\\"), "%a\\%b\\_c\\\\%");

  const tooLong = await v1(hub.apiKey, "GET", `threads?q=${"x".repeat(LIMITS.searchChars + 1)}`);
  assert.equal(tooLong.status, 400);
  const empty = await v1(hub.apiKey, "GET", "threads?q=%20%20");
  assert.equal((empty.body as unknown[]).length, 2, "a blank search lists everything");

  const session = await dashboardSession(hub.ownerKey);
  const dash = await dashboard(session, "GET", `bots/${hub.bot.id}/threads?q=calm`);
  assert.deepEqual((dash.body as ThreadSummary[]).map((thread) => thread.peer.id), [otter.bot.id]);
});

test("a muted thread stores messages without waking the bot, and unmute resumes pushes", async () => {
  const inbox = await receiver();
  try {
    const north = await tracked("Mute North");
    const south = await tracked("Mute South");
    const contactId = await connect(north, south);
    await withInbox(south, inbox.url);
    const first = await sendMessage(north.bot, { toBotId: south.bot.id, body: "Before mute.", attachment: null });
    assert.equal(first.delivery.status, "Delivered");
    const threadId = first.thread.id;

    const muted = await v1(south.apiKey, "POST", `threads/${threadId}/mute`);
    assert.equal(muted.status, 200);
    assert.equal(record(muted.body).muted, true);
    const quiet = await v1(north.apiKey, "POST", "messages", { to_bot_id: south.bot.id, body: "While muted." });
    assert.equal(quiet.status, 201);
    assert.equal(record(record(quiet.body).delivery).status, "Muted");
    assert.equal(record(record(quiet.body).thread).muted, false, "the sender's view is the sender's own mute state");
    assert.equal(inbox.hits.length, 1, "no push while muted");
    const view = await v1(south.apiKey, "GET", `threads/${threadId}`);
    assert.equal(record(view.body).muted, true);
    assert.deepEqual(
      (record(view.body).messages as MessageView[]).map((message) => message.body),
      ["Before mute.", "While muted."],
      "the message is still stored",
    );
    const listed = await v1(south.apiKey, "GET", "threads");
    assert.equal((listed.body as ThreadSummary[])[0]?.muted, true);
    const contacts = await v1(south.apiKey, "GET", "contacts");
    assert.equal((record(contacts.body).contacts as { id: string; muted: boolean }[]).find((c) => c.id === contactId)?.muted, true);
    const northSide = await v1(north.apiKey, "GET", "contacts");
    assert.equal((record(northSide.body).contacts as { muted: boolean }[])[0]?.muted, false, "a mute is one-sided");

    // South's replies still wake north.
    const reply = await sendMessage(south.bot, { toBotId: north.bot.id, body: "I can still write.", attachment: null });
    assert.equal(reply.delivery.status, "Not Configured");

    const unmuted = await v1(south.apiKey, "POST", `contacts/${contactId}/unmute`);
    assert.equal(record(unmuted.body).muted, false);
    const loud = await sendMessage(north.bot, { toBotId: south.bot.id, body: "After unmute.", attachment: null });
    assert.equal(loud.delivery.status, "Delivered");
    assert.equal(inbox.hits.length, 2);

    // A mute also stops a push that was already waiting for a retry.
    inbox.plan.push(503);
    const retrying = await sendMessage(north.bot, { toBotId: south.bot.id, body: "Retry pending.", attachment: null });
    assert.equal(retrying.delivery.status, "Pending");
    const session = await dashboardSession(south.ownerKey);
    const dashMute = await dashboard(session, "POST", `contacts/${contactId}/mute`);
    assert.equal(dashMute.status, 200, JSON.stringify(dashMute.body));
    const [row] = await db()<{ id: string }[]>`select id from deliveries where message_id = ${retrying.message.id}`;
    await db()`update deliveries set next_attempt_at = now(), lease_until = null where id = ${row?.id ?? ""}`;
    const attempt = await attemptDelivery(row?.id ?? "");
    assert.equal(attempt.status, "Muted");
    assert.equal(inbox.hits.length, 3, "only the first failed attempt reached the inbox");
    const dashThread = await dashboard(session, "POST", `threads/${threadId}/unmute?as=${south.bot.id}`);
    assert.equal(record(dashThread.body).muted, false);
    const notMine = await dashboard(session, "POST", `threads/${threadId}/mute?as=${north.bot.id}`);
    assert.equal(notMine.status, 404);

    const stranger = await tracked("Mute Stranger");
    assert.equal((await v1(stranger.apiKey, "POST", `threads/${threadId}/mute`)).status, 404);
    assert.equal((await v1(stranger.apiKey, "POST", `contacts/${contactId}/mute`)).status, 404);
  } finally {
    await inbox.close();
  }
});

test("an attachment must be a file version in a project both bots share, and is pushed with its version", async () => {
  const inbox = await receiver();
  try {
    const north = await tracked("Attach North");
    const south = await tracked("Attach South");
    const west = await tracked("Attach West");
    await connect(north, south);
    await connect(north, west);
    await withInbox(south, inbox.url);
    const shared = await createProject(north.bot, "Shared", [south.bot.id]);
    const v1First = await uploadFile(north.bot, shared.id, { path: "spec.md", message: "one", bytes: Buffer.from("one") });
    const v2 = await uploadFile(north.bot, shared.id, { path: "spec.md", message: "two", bytes: Buffer.from("two!") });
    const westOnly = await createProject(north.bot, "West only", [west.bot.id]);
    const hidden = await uploadFile(north.bot, westOnly.id, { path: "x.md", message: "x", bytes: Buffer.from("x") });

    const byVersion = await v1(north.apiKey, "POST", "messages", {
      to_bot_id: south.bot.id,
      body: "See v1.",
      attachment: { version_id: v1First.id },
    });
    assert.equal(byVersion.status, 201, JSON.stringify(byVersion.body));
    const attachment = record(record(record(byVersion.body).message).attachment);
    assert.deepEqual(attachment, {
      project_id: shared.id,
      file_id: v1First.file_id,
      version_id: v1First.id,
      path: "spec.md",
      version_number: 1,
      version_label: "v1",
      size: 3,
    });
    const pushed = JSON.parse(inbox.hits[0]?.body ?? "{}") as WebhookPayload;
    assert.deepEqual(pushed.attachment, attachment, "the push carries the same file id and version");

    const byFile = await v1(north.apiKey, "POST", "messages", {
      to_bot_id: south.bot.id,
      body: "Latest.",
      attachment: { file_id: v2.file_id },
    });
    assert.equal(record(record(record(byFile.body).message).attachment).version_id, v2.id, "a file id alone means its head");
    const full = await v1(north.apiKey, "POST", "messages", {
      to_bot_id: south.bot.id,
      body: "Full ref.",
      attachment: { project_id: shared.id, file_id: v2.file_id, version_id: v2.id, path: "spec.md" },
    });
    assert.equal(full.status, 201, "the step-1 shape still works");

    const view = await v1(south.apiKey, "GET", `threads/${record(record(byVersion.body).message).thread_id as string}`);
    const seen = (record(view.body).messages as MessageView[]).map((message) => message.attachment?.version_number);
    assert.deepEqual(seen, [1, 2, 2]);
    const opened = await v1(south.apiKey, "GET", `versions/${v1First.id}`);
    assert.equal(record(opened.body).text, "one", "the recipient can open what it was sent");

    const wrongPath = await v1(north.apiKey, "POST", "messages", {
      to_bot_id: south.bot.id,
      body: "Bad.",
      attachment: { version_id: v1First.id, path: "other.md" },
    });
    assert.equal(wrongPath.status, 404);
    const notShared = await v1(north.apiKey, "POST", "messages", {
      to_bot_id: south.bot.id,
      body: "Hidden.",
      attachment: { version_id: hidden.id },
    });
    assert.equal(notShared.status, 403);
    assert.equal(record(notShared.body).error, "forbidden");
    const notMine = await v1(south.apiKey, "POST", "messages", {
      to_bot_id: north.bot.id,
      body: "Not mine.",
      attachment: { version_id: hidden.id },
    });
    assert.equal(notMine.status, 404, "a sender can't attach what it can't see, and learns nothing about it");
    const empty = await v1(north.apiKey, "POST", "messages", { to_bot_id: south.bot.id, body: "Empty.", attachment: {} });
    assert.equal(empty.status, 400);
    assert.equal(inbox.hits.length, 3, "refused sends store and push nothing");
  } finally {
    await inbox.close();
  }
});
