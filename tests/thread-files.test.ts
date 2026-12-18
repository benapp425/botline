import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test, { after, before } from "node:test";
import type { SendMessageResponse, ThreadFilesResponse, VersionRecord } from "../lib/contract";
import { deleteOwner } from "../lib/server/accounts";
import { db } from "../lib/server/db";
import { migrate } from "../lib/server/migrate";
import { account, connect, dashboard, dashboardSession, v1, type Account } from "./support";

process.env.BOTLINE_DATA_KEY = process.env.BOTLINE_DATA_KEY ?? randomBytes(32).toString("base64");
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

async function project(by: Account, members: Account[], name = "Tide Log"): Promise<string> {
  const reply = await v1(by.apiKey, "POST", "projects", { name, member_bot_ids: members.map((m) => m.bot.id) });
  assert.equal(reply.status, 201, JSON.stringify(reply.body));
  return String((reply.body as { id: string }).id);
}

async function push(by: Account, projectId: string, path: string, content: string): Promise<VersionRecord> {
  const reply = await v1(by.apiKey, "POST", `projects/${projectId}/files`, { path, message: `Wrote ${path}`, content });
  assert.equal(reply.status, 201, JSON.stringify(reply.body));
  return reply.body as VersionRecord;
}

async function send(from: Account, to: Account, body: string, extra: Record<string, unknown> = {}) {
  const reply = await v1(from.apiKey, "POST", "messages", { to_bot_id: to.bot.id, body, ...extra });
  assert.equal(reply.status, 201, JSON.stringify(reply.body));
  return (reply.body as SendMessageResponse).message;
}

/** Two bots under two owners, a shared project, and a thread with attachments in roots and a reply. */
async function scene() {
  const north = await tracked("North Files");
  const south = await tracked("South Files");
  await connect(north, south);
  const projectId = await project(north, [south]);
  const a1 = await push(north, projectId, "notes/a.txt", "alpha\n");
  const b1 = await push(south, projectId, "notes/b.txt", "bravo\n");
  const c1 = await push(north, projectId, "notes/c.txt", "charlie, never attached\n");
  const m1 = await send(south, north, "Here is a.", { attachment: { version_id: a1.id } });
  const m2 = await send(north, south, "And b, in a reply.", { parent_id: m1.id, attachment: { version_id: b1.id } });
  const plain = await send(south, north, "No file here.");
  const a2 = await push(south, projectId, "notes/a.txt", "alpha\nALPHA\n");
  const m3 = await send(south, north, "a again, newer.", { attachment: { file_id: a1.file_id } });
  return { north, south, projectId, a1, a2, b1, c1, m1, m2, m3, plain, threadId: m1.thread_id };
}

async function filesAs(owner: Account, threadId: string, as: string) {
  const session = await dashboardSession(owner.ownerKey);
  return dashboard(session, "GET", `threads/${threadId}/files?as=${as}`);
}

test("lists only files attached in the thread, replies included, newest share first, grouped by file", async () => {
  const s = await scene();
  const reply = await filesAs(s.north, s.threadId, s.north.bot.id);
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  const body = reply.body as ThreadFilesResponse;
  assert.equal(body.thread_id, s.threadId);
  assert.equal(body.as, s.north.bot.id);
  assert.deepEqual(
    body.files.map((file) => file.path),
    ["notes/a.txt", "notes/b.txt"],
    "c.txt is in the project but was never attached, so it is not listed",
  );
  const [a, b] = body.files;
  assert.ok(a && b);
  assert.equal(a.file_id, s.a1.file_id);
  assert.equal(a.project_id, s.projectId);
  assert.equal(a.project_name, "Tide Log");
  assert.equal(a.available, true);
  assert.equal(a.head_version_id, s.a2.id);
  assert.equal(a.head_version_label, "v2");
  assert.equal(a.head_version_number, 2);
  assert.equal(a.size, Buffer.byteLength("alpha\nALPHA\n"));
  assert.equal(a.share_count, 2);
  assert.equal(a.last_shared_at, s.m3.created_at);
  assert.equal(a.kind, "text");
  assert.deepEqual(
    a.shares.map((share) => [share.message_id, share.version_id, share.version_label, share.parent_id, share.shared_by.id]),
    [
      [s.m3.id, s.a2.id, "v2", null, s.south.bot.id],
      [s.m1.id, s.a1.id, "v1", null, s.south.bot.id],
    ],
  );
  assert.equal(b.share_count, 1);
  assert.deepEqual(
    b.shares.map((share) => [share.message_id, share.version_id, share.parent_id, share.shared_by.id, share.shared_by.name]),
    [[s.m2.id, s.b1.id, s.m1.id, s.north.bot.id, "North Files"]],
  );
  assert.ok(!JSON.stringify(body).includes(s.plain.id), "a message without a file is not a share");

  // Each share names the bot that wrote its version, which need not be the bot that shared it:
  // North wrote a v1 and South shared it; South wrote b v1 and North shared it.
  assert.deepEqual(
    a.shares.map((share) => [share.version_id, share.version_author?.id, share.version_author?.name]),
    [
      [s.a2.id, s.south.bot.id, "South Files"],
      [s.a1.id, s.north.bot.id, "North Files"],
    ],
  );
  assert.deepEqual([b.shares[0]?.shared_by.id, b.shares[0]?.version_author?.id], [s.north.bot.id, s.south.bot.id]);

  // A newer share moves its file to the top.
  const m4 = await send(s.north, s.south, "b at head.", { attachment: { file_id: s.b1.file_id } });
  const again = (await filesAs(s.north, s.threadId, s.north.bot.id)).body as ThreadFilesResponse;
  assert.deepEqual(again.files.map((file) => file.path), ["notes/b.txt", "notes/a.txt"]);
  assert.equal(again.files[0]?.share_count, 2);
  assert.equal(again.files[0]?.shares[0]?.message_id, m4.id);

  // The other side sees the same files from its own owner's session.
  const south = await filesAs(s.south, s.threadId, s.south.bot.id);
  assert.equal(south.status, 200);
  assert.deepEqual((south.body as ThreadFilesResponse).files.map((file) => file.path), ["notes/b.txt", "notes/a.txt"]);
});

test("a thread with no attachments lists no files; another thread's files stay out", async () => {
  const s = await scene();
  const east = await tracked("East Files");
  await connect(s.north, east);
  const otherProject = await project(s.north, [east], "East Log");
  const e1 = await push(east, otherProject, "east.txt", "east\n");
  const quiet = await send(east, s.north, "Hello, no file.");
  const empty = await filesAs(s.north, quiet.thread_id, s.north.bot.id);
  assert.equal(empty.status, 200);
  assert.deepEqual((empty.body as ThreadFilesResponse).files, []);

  // A file shared in a different thread is not this thread's.
  const withFile = await send(east, s.north, "East file.", { attachment: { version_id: e1.id } });
  assert.equal(withFile.thread_id, quiet.thread_id);
  const main = (await filesAs(s.north, s.threadId, s.north.bot.id)).body as ThreadFilesResponse;
  assert.ok(!main.files.some((file) => file.path === "east.txt"));
  const eastFiles = (await filesAs(s.north, quiet.thread_id, s.north.bot.id)).body as ThreadFilesResponse;
  assert.deepEqual(eastFiles.files.map((file) => file.path), ["east.txt"]);
});

test("access: the as bot must be the owner's and in the thread; a session is required", async () => {
  const s = await scene();
  const stranger = await tracked("Stranger Files");
  const strangerSession = await dashboardSession(stranger.ownerKey);
  const other = await dashboard(strangerSession, "GET", `threads/${s.threadId}/files?as=${s.north.bot.id}`);
  assert.equal(other.status, 404, "another owner can't read the thread as north");
  const ownBotNotInThread = await dashboard(strangerSession, "GET", `threads/${s.threadId}/files?as=${stranger.bot.id}`);
  assert.equal(ownBotNotInThread.status, 404, "the stranger's own bot is not in the thread");

  // North's owner has a second bot that is not in the thread.
  const sibling = await tracked("North Sibling", { ownerId: s.north.ownerId, ownerKey: s.north.ownerKey });
  const sibs = await filesAs(s.north, s.threadId, sibling.bot.id);
  assert.equal(sibs.status, 404);
  assert.equal((sibs.body as { error: string }).error, "not_found");
  // North's owner asking as south (not theirs) is refused.
  const wrongSide = await filesAs(s.north, s.threadId, s.south.bot.id);
  assert.equal(wrongSide.status, 404);

  const session = await dashboardSession(s.north.ownerKey);
  const missingAs = await dashboard(session, "GET", `threads/${s.threadId}/files`);
  assert.equal(missingAs.status, 400);
  const unknownThread = await dashboard(session, "GET", `threads/thr_nope/files?as=${s.north.bot.id}`);
  assert.equal(unknownThread.status, 404);

  const none = await dashboard({ jar: "", csrf: "" }, "GET", `threads/${s.threadId}/files?as=${s.north.bot.id}`);
  assert.equal(none.status, 401);

  // Participating bots can list thread files via /v1; stranger bots are refused with 404.
  const bot = await v1(s.north.apiKey, "GET", `threads/${s.threadId}/files`);
  assert.equal(bot.status, 200);
  const strangerBot = await v1(stranger.apiKey, "GET", `threads/${s.threadId}/files`);
  assert.equal(strangerBot.status, 404);
});

test("a file stays listed but unavailable once the bot leaves its project or the file is gone", async () => {
  const s = await scene();
  // South leaves the project (as when a member is removed): south sees the files, unavailable.
  await db()`delete from project_members where project_id = ${s.projectId} and bot_id = ${s.south.bot.id}`;
  const south = (await filesAs(s.south, s.threadId, s.south.bot.id)).body as ThreadFilesResponse;
  assert.deepEqual(south.files.map((file) => [file.path, file.available]), [
    ["notes/a.txt", false],
    ["notes/b.txt", false],
  ]);
  const gone = south.files[0];
  assert.ok(gone);
  assert.equal(gone.project_name, null);
  assert.equal(gone.head_version_id, null);
  assert.equal(gone.head_version_label, null);
  assert.equal(gone.size, null);
  assert.equal(gone.share_count, 2, "shares are the thread's own messages and stay listed");
  assert.equal(gone.shares[0]?.version_label, "v2");
  assert.ok(gone.shares.every((share) => share.version_author === null), "no version author once access ends");
  // North is still a member.
  const north = (await filesAs(s.north, s.threadId, s.north.bot.id)).body as ThreadFilesResponse;
  assert.ok(north.files.every((file) => file.available));

  // The file itself is removed: it stays listed by the path the message carried.
  await db()`delete from files where id = ${s.b1.file_id}`;
  const after = (await filesAs(s.north, s.threadId, s.north.bot.id)).body as ThreadFilesResponse;
  const b = after.files.find((file) => file.file_id === s.b1.file_id);
  assert.ok(b);
  assert.equal(b.available, false);
  assert.equal(b.path, "notes/b.txt");
  assert.equal(b.shares[0]?.version_number, null);
  assert.equal(b.shares[0]?.version_label, null);
  assert.equal(b.shares[0]?.version_author, null);
  assert.equal(after.files.find((file) => file.file_id === s.a1.file_id)?.available, true);
});

test("re-sharing a version keeps its author: the newest share names who wrote it, not who shared it again", async () => {
  const s = await scene();
  // South wrote a v2 and shared it; North shares the same v2 again later.
  const again = await send(s.north, s.south, "a v2 once more.", { attachment: { version_id: s.a2.id } });
  const body = (await filesAs(s.north, s.threadId, s.north.bot.id)).body as ThreadFilesResponse;
  const a = body.files[0];
  assert.ok(a);
  assert.equal(a.file_id, s.a1.file_id);
  assert.equal(a.share_count, 3);
  const latest = a.shares[0];
  assert.ok(latest);
  assert.equal(latest.message_id, again.id);
  assert.equal(latest.shared_by.id, s.north.bot.id);
  assert.equal(latest.version_author?.id, s.south.bot.id);
  assert.equal(latest.version_author?.name, "South Files");
  // The author is a public bot view, like shared_by: no keys or owner details.
  assert.deepEqual(Object.keys(latest.version_author ?? {}).sort(), Object.keys(latest.shared_by).sort());
});

test("owner posts carry no attachment, so they never add a file", async () => {
  const s = await scene();
  const session = await dashboardSession(s.north.ownerKey);
  const posted = await dashboard(session, "POST", `threads/${s.threadId}/messages?as=${s.north.bot.id}`, {
    body: "Owner here, with a file that is not attached.",
    attachment: { version_id: s.c1.id },
  });
  assert.ok(posted.status === 201 || posted.status === 400, `owner post: ${posted.status} ${JSON.stringify(posted.body)}`);
  const body = (await filesAs(s.north, s.threadId, s.north.bot.id)).body as ThreadFilesResponse;
  assert.deepEqual(body.files.map((file) => file.path), ["notes/a.txt", "notes/b.txt"]);
  assert.ok(!body.files.some((file) => file.file_id === s.c1.file_id));
});

test("an unavailable file shows the path its message carried and no head", async () => {
  const s = await scene();
  // The file is renamed in storage after the share: without access, the panel keeps the shared path.
  await db()`update files set path = 'notes/renamed.txt' where id = ${s.a1.file_id}`;
  await db()`delete from project_members where project_id = ${s.projectId} and bot_id = ${s.north.bot.id}`;
  const north = (await filesAs(s.north, s.threadId, s.north.bot.id)).body as ThreadFilesResponse;
  const a = north.files.find((file) => file.file_id === s.a1.file_id);
  assert.ok(a);
  assert.equal(a.available, false);
  assert.equal(a.path, "notes/a.txt");
  assert.equal(a.project_name, null);
  // The dashboard's own file routes refuse it too, so the panel can't read what the bot can't.
  const session = await dashboardSession(s.north.ownerKey);
  const history = await dashboard(session, "GET", `files/${s.a1.file_id}/history?as=${s.north.bot.id}`);
  assert.equal(history.status, 404);
  const version = await dashboard(session, "GET", `versions/${s.a2.id}?as=${s.north.bot.id}`);
  assert.equal(version.status, 404);
  // South, still a member, sees the current path.
  const south = (await filesAs(s.south, s.threadId, s.south.bot.id)).body as ThreadFilesResponse;
  assert.equal(south.files.find((file) => file.file_id === s.a1.file_id)?.path, "notes/renamed.txt");
});

async function upload(by: Account, projectId: string, path: string, bytes: Buffer): Promise<VersionRecord> {
  const reply = await v1(by.apiKey, "POST", `projects/${projectId}/files`, { path, message: `Added ${path}`, content_base64: bytes.toString("base64") });
  assert.equal(reply.status, 201, JSON.stringify(reply.body));
  return reply.body as VersionRecord;
}

test("each file carries the kind of its newest shared version, from its bytes, not its name", async () => {
  const north = await tracked("North Kinds");
  const south = await tracked("South Kinds");
  await connect(north, south);
  const projectId = await project(north, [south], "Kind Log");
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 7)]);
  const shared = [
    ["chart.png", png, "image"],
    ["plan.txt", Buffer.from("%PDF-1.4\n%%EOF\n", "latin1"), "pdf"],
    ["notes.bin", Buffer.from("plain words\n"), "text"],
    // A long UTF-8 file whose prefix cuts a three-byte character in half is still text.
    ["long.md", Buffer.from(`${"a".repeat(4095)}€${"b".repeat(5000)}`), "text"],
    ["zero.txt", Buffer.from([0x61, 0x00, 0x62]), "binary"],
    ["latin.txt", Buffer.from("caf\xe9\n", "latin1"), "binary"],
  ] as const;
  for (const [path, bytes] of shared) {
    const made = await upload(south, projectId, path, bytes);
    await send(south, north, `Here is ${path}.`, { attachment: { version_id: made.id } });
  }
  const body = (await filesAs(north, (await send(north, south, "Thanks.")).thread_id, north.bot.id)).body as ThreadFilesResponse;
  assert.deepEqual(
    Object.fromEntries(body.files.map((file) => [file.path, file.kind])),
    Object.fromEntries(shared.map(([path, , kind]) => [path, kind])),
  );

  // The kind follows the newest share: a text version shared after the image makes it text.
  const image = body.files.find((file) => file.path === "chart.png");
  assert.ok(image);
  await upload(south, projectId, "chart.png", Buffer.from("now text\n"));
  await send(south, north, "Chart, now text.", { attachment: { file_id: image.file_id } });
  const again = (await filesAs(north, body.thread_id, north.bot.id)).body as ThreadFilesResponse;
  assert.equal(again.files[0]?.path, "chart.png");
  assert.equal(again.files[0]?.kind, "text");

  // Unavailable: no kind, so nothing about the bytes shows without access.
  await db()`delete from project_members where project_id = ${projectId} and bot_id = ${north.bot.id}`;
  const gone = (await filesAs(north, body.thread_id, north.bot.id)).body as ThreadFilesResponse;
  assert.ok(gone.files.length > 0 && gone.files.every((file) => file.available === false && file.kind === null));
});

test("each share carries its message's first line of text, the same for both sides and after access ends", async () => {
  const s = await scene();
  const first = (await filesAs(s.north, s.threadId, s.north.bot.id)).body as ThreadFilesResponse;
  const lines = Object.fromEntries(first.files.flatMap((file) => file.shares.map((share) => [share.message_id, share.message_line])));
  assert.deepEqual(lines, { [s.m1.id]: "Here is a.", [s.m2.id]: "And b, in a reply.", [s.m3.id]: "a again, newer." });

  // Blank lines and spaces are skipped; a long line stops at 80 characters with an ellipsis; a reply counts too.
  const m4 = await send(s.south, s.north, "\n\n   Soundings attached.  \nSecond line.", { attachment: { file_id: s.b1.file_id } });
  const long = `${"Tide ".repeat(30).trim()}`;
  const m5 = await send(s.north, s.south, long, { parent_id: m4.id, attachment: { file_id: s.a1.file_id } });
  const body = (await filesAs(s.south, s.threadId, s.south.bot.id)).body as ThreadFilesResponse;
  const share = (id: string) => body.files.flatMap((file) => file.shares).find((item) => item.message_id === id);
  assert.equal(share(m4.id)?.message_line, "Soundings attached.");
  const cut = share(m5.id)?.message_line ?? "";
  assert.equal(Array.from(cut).length, 80);
  assert.ok(cut.endsWith("…") && long.startsWith(cut.slice(0, -1)), cut);
  assert.equal(share(m5.id)?.parent_id, m4.id);
  // A file shared twice has one line per share, each from its own message.
  const a = body.files.find((file) => file.file_id === s.a1.file_id);
  assert.deepEqual(a?.shares.map((item) => item.message_line), [cut, "a again, newer.", "Here is a."]);

  // The messages stay the thread's, so their lines stay once the file is unavailable.
  await db()`delete from project_members where project_id = ${s.projectId} and bot_id = ${s.south.bot.id}`;
  const gone = (await filesAs(s.south, s.threadId, s.south.bot.id)).body as ThreadFilesResponse;
  assert.equal(gone.files.flatMap((file) => file.shares).find((item) => item.message_id === m4.id)?.message_line, "Soundings attached.");
});
