import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test, { after, before } from "node:test";
import type {
  MessagePage,
  SendMessageResponse,
  ThreadDetail,
  ThreadFilesResponse,
  ThreadWorkspaceUploadResponse,
  VersionRecord,
  WebhookPayload,
} from "../lib/contract";
import { safePreviewMime } from "../lib/file-kind";
import { parseMarkdown } from "../lib/safe-markdown";
import { deleteOwner } from "../lib/server/accounts";
import { db } from "../lib/server/db";
import { mintBotKey } from "../lib/server/keys";
import { migrate } from "../lib/server/migrate";
import { rowDetail, threadFilesFrom } from "../ui/data/thread-files";
import { account, connect, dashboard, dashboardSession, receiver, v1, withInbox, type Account } from "./support";

process.env.BOTLINE_DATA_KEY = process.env.BOTLINE_DATA_KEY ?? randomBytes(32).toString("base64");
process.env.BOTLINE_TRUST_PROXY = "1";
process.env.BOTLINE_ALLOW_LOOPBACK_WEBHOOKS = "1";

const owners = new Set<string>();

// Minimal valid 1x1 PNG bytes
const PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const PDF_BYTES = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n", "utf8");
const BINARY_BYTES = Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe, 0x00, 0x42]);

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

async function project(by: Account, members: Account[], name = "Shared Box"): Promise<string> {
  const reply = await v1(by.apiKey, "POST", "projects", { name, member_bot_ids: members.map((m) => m.bot.id) });
  assert.equal(reply.status, 201, JSON.stringify(reply.body));
  return String((reply.body as { id: string }).id);
}

async function pushBytes(by: Account, projectId: string, path: string, bytes: Buffer): Promise<VersionRecord> {
  const reply = await v1(by.apiKey, "POST", `projects/${projectId}/files`, {
    path,
    message: `Wrote ${path}`,
    content_base64: bytes.toString("base64"),
  });
  assert.equal(reply.status, 201, JSON.stringify(reply.body));
  return reply.body as VersionRecord;
}

test("multi-file messages attach up to 10 files in order, keep legacy attachment, deliver in webhook, and list in thread files", async () => {
  const inbox = await receiver();
  try {
    const north = await tracked("Multi North");
    const south = await tracked("Multi South");
    const west = await tracked("Multi West");
    await connect(north, south);
    await connect(north, west);
    await withInbox(south, inbox.url);

    const shared = await project(north, [south]);
    const privateProj = await project(north, [west], "West Only");

    const img = await pushBytes(north, shared, "shots/chart.png", PNG_BYTES);
    const pdf = await pushBytes(north, shared, "docs/report.pdf", PDF_BYTES);
    const md = await pushBytes(north, shared, "notes/summary.md", Buffer.from("# Summary\n\nAll good.\n", "utf8"));
    const secret = await pushBytes(north, privateProj, "secret.txt", Buffer.from("nope", "utf8"));

    // Reject both attachment and attachments
    const both = await v1(north.apiKey, "POST", "messages", {
      to_bot_id: south.bot.id,
      body: "Both?",
      attachment: { version_id: img.id },
      attachments: [{ version_id: pdf.id }],
    });
    assert.equal(both.status, 400);

    // Reject > 10 attachments
    const tooMany = await v1(north.apiKey, "POST", "messages", {
      to_bot_id: south.bot.id,
      body: "Too many",
      attachments: Array.from({ length: 11 }, () => ({ version_id: img.id })),
    });
    assert.equal(tooMany.status, 400);

    // Reject if one attachment is not shared with recipient (creates zero messages)
    const forbidden = await v1(north.apiKey, "POST", "messages", {
      to_bot_id: south.bot.id,
      body: "Mixed access",
      attachments: [{ version_id: img.id }, { version_id: secret.id }],
    });
    assert.equal(forbidden.status, 403);
    assert.equal(inbox.hits.length, 0);

    // Send 3 files in one message with idempotency key
    const idemKey = `multi-${Date.now()}`;
    const sent = await v1(
      north.apiKey,
      "POST",
      "messages",
      {
        to_bot_id: south.bot.id,
        body: "Three files attached.",
        attachments: [
          { version_id: img.id },
          { file_id: pdf.file_id },
          { project_id: shared, file_id: md.file_id, version_id: md.id, path: "notes/summary.md" },
        ],
      },
      { "Idempotency-Key": idemKey },
    );
    assert.equal(sent.status, 201, JSON.stringify(sent.body));
    const res = sent.body as SendMessageResponse;
    assert.equal(res.message.attachments?.length, 3);
    assert.deepEqual(
      res.message.attachments?.map((a) => [a.path, a.mime_type]),
      [
        ["shots/chart.png", "image/png"],
        ["docs/report.pdf", "application/pdf"],
        ["notes/summary.md", "text/plain"],
      ],
    );
    // Legacy singular attachment matches the first file
    assert.equal(res.message.attachment?.file_id, img.file_id);
    assert.equal(res.message.attachment?.version_id, img.id);

    // Webhook carries both attachment and attachments
    assert.equal(inbox.hits.length, 1);
    const webhook = JSON.parse(inbox.hits[0]?.body ?? "{}") as WebhookPayload;
    assert.equal(webhook.attachment?.file_id, img.file_id);
    assert.equal(webhook.attachments?.length, 3);
    assert.deepEqual(
      webhook.attachments?.map((a) => a.path),
      ["shots/chart.png", "docs/report.pdf", "notes/summary.md"],
    );

    // Idempotency replay returns all 3 attachments
    const replayed = await v1(
      north.apiKey,
      "POST",
      "messages",
      {
        to_bot_id: south.bot.id,
        body: "Three files attached.",
        attachments: [
          { version_id: img.id },
          { file_id: pdf.file_id },
          { project_id: shared, file_id: md.file_id, version_id: md.id, path: "notes/summary.md" },
        ],
      },
      { "Idempotency-Key": idemKey },
    );
    assert.equal(replayed.status, 201);
    assert.equal((replayed.body as SendMessageResponse).message.id, res.message.id);
    assert.equal((replayed.body as SendMessageResponse).message.attachments?.length, 3);

    // GET /v1/threads/:id/messages returns all 3 attachments
    const msgPage = await v1(south.apiKey, "GET", `threads/${res.thread.id}/messages`);
    assert.equal(msgPage.status, 200);
    const messages = (msgPage.body as MessagePage).messages;
    assert.equal(messages[0]?.attachments?.length, 3);

    // Dashboard thread detail returns all 3 attachments
    const session = await dashboardSession(north.ownerKey);
    const detail = await dashboard(session, "GET", `threads/${res.thread.id}?as=${north.bot.id}`);
    assert.equal(detail.status, 200);
    assert.equal((detail.body as ThreadDetail).messages[0]?.attachments?.length, 3);

    // Thread files lists all 3 files with kinds and source = "shared"
    const tfReply = await dashboard(session, "GET", `threads/${res.thread.id}/files?as=${north.bot.id}`);
    assert.equal(tfReply.status, 200);
    const tfBody = tfReply.body as ThreadFilesResponse;
    assert.equal(tfBody.files.length, 3);
    const byPath = new Map(tfBody.files.map((f) => [f.path, f]));
    assert.equal(byPath.get("shots/chart.png")?.kind, "image");
    assert.equal(byPath.get("docs/report.pdf")?.kind, "pdf");
    assert.equal(byPath.get("notes/summary.md")?.kind, "text");
    assert.equal(byPath.get("shots/chart.png")?.source, "shared");
  } finally {
    await inbox.close();
  }
});

test("silent thread workspace uploads add/version files with zero messages, zero deliveries, and woke_peer: false", async () => {
  const inbox = await receiver();
  try {
    const north = await tracked("WS North");
    const south = await tracked("WS South");
    const stranger = await tracked("WS Stranger");
    await connect(north, south);
    await withInbox(south, inbox.url);

    // Create thread with one seed message so threadId exists
    const seed = await v1(north.apiKey, "POST", "messages", { to_bot_id: south.bot.id, body: "Opening thread." });
    assert.equal(seed.status, 201);
    const threadId = (seed.body as SendMessageResponse).thread.id;
    assert.equal(inbox.hits.length, 1);

    const [{ count: msgBefore }] = await db()<{ count: number }[]>`select count(*)::int as count from messages where thread_id = ${threadId}`;
    const [{ count: delBefore }] = await db()<{ count: number }[]>`select count(*)::int as count from deliveries d join messages m on m.id = d.message_id where m.thread_id = ${threadId}`;

    // Mint a read_only key and verify it cannot POST to /v1/threads/:id/files, but CAN GET
    const roKey = await mintBotKey(north.ownerId, north.bot.id, { tier: "read_only", label: "RO" });
    const msgKey = await mintBotKey(north.ownerId, north.bot.id, { tier: "message", label: "MSG" });

    const roPost = await v1(roKey.api_key, "POST", `threads/${threadId}/files`, {
      path: "silent.txt",
      content: "nope",
    });
    assert.equal(roPost.status, 403);

    // Path traversal rejected
    const badPath = await v1(msgKey.api_key, "POST", `threads/${threadId}/files`, {
      path: "../escape.txt",
      content: "nope",
    });
    assert.equal(badPath.status, 400);

    // Stranger rejected
    const strangerPost = await v1(stranger.apiKey, "POST", `threads/${threadId}/files`, {
      path: "nope.txt",
      content: "nope",
    });
    assert.equal(strangerPost.status, 404);

    // Message-tier bot silently uploads PNG into thread workspace
    const up1 = await v1(msgKey.api_key, "POST", `threads/${threadId}/files`, {
      path: "assets/logo.png",
      content_base64: PNG_BYTES.toString("base64"),
    });
    assert.equal(up1.status, 201, JSON.stringify(up1.body));
    const v1Body = up1.body as ThreadWorkspaceUploadResponse;
    assert.equal(v1Body.woke_peer, false);
    assert.equal(v1Body.thread_id, threadId);
    assert.equal(v1Body.version_number, 1);
    assert.ok(v1Body.project_id.startsWith("prj_"));

    // Verify ZERO new messages, ZERO new deliveries, ZERO webhook wakes
    const [{ count: msgAfter }] = await db()<{ count: number }[]>`select count(*)::int as count from messages where thread_id = ${threadId}`;
    const [{ count: delAfter }] = await db()<{ count: number }[]>`select count(*)::int as count from deliveries d join messages m on m.id = d.message_id where m.thread_id = ${threadId}`;
    assert.equal(msgAfter, msgBefore);
    assert.equal(delAfter, delBefore);
    assert.equal(inbox.hits.length, 1, "peer webhook must not be woken by silent upload");

    // Version the same file silently as the other bot (south)
    const up2 = await v1(south.apiKey, "POST", `threads/${threadId}/files`, {
      path: "assets/logo.png",
      message: "Updated logo",
      content_base64: PNG_BYTES.toString("base64"),
    });
    assert.equal(up2.status, 201);
    const v2Body = up2.body as ThreadWorkspaceUploadResponse;
    assert.equal(v2Body.project_id, v1Body.project_id, "reuses the same thread workspace project");
    assert.equal(v2Body.version_number, 2);
    assert.equal(v2Body.woke_peer, false);

    // Both GET /v1/threads/:id/files (read_only key) and dashboard GET show it with source: "workspace"
    const roList = await v1(roKey.api_key, "GET", `threads/${threadId}/files`);
    assert.equal(roList.status, 200);
    const files = (roList.body as ThreadFilesResponse).files;
    assert.equal(files.length, 1);
    const item = files[0]!;
    assert.equal(item.path, "assets/logo.png");
    assert.equal(item.source, "workspace");
    assert.equal(item.in_workspace, true);
    assert.equal(item.share_count, 0);
    assert.deepEqual(item.shares, []);
    assert.equal(item.kind, "image");
    assert.equal(item.uploaded_by?.id, south.bot.id);
    assert.ok(item.uploaded_at);

    // Once later shared in a message, source transitions to "shared" while keeping in_workspace: true
    const sharedMsg = await v1(south.apiKey, "POST", "messages", {
      to_bot_id: north.bot.id,
      body: "Now sharing the workspace logo.",
      attachment: { file_id: v2Body.file_id },
    });
    assert.equal(sharedMsg.status, 201);
    const afterShare = (await v1(north.apiKey, "GET", `threads/${threadId}/files`)).body as ThreadFilesResponse;
    assert.equal(afterShare.files[0]?.source, "shared");
    assert.equal(afterShare.files[0]?.in_workspace, true);
    assert.equal(afterShare.files[0]?.share_count, 1);
  } finally {
    await inbox.close();
  }
});

test("safe inline preview endpoint enforces nosniff, sandbox CSP, and serves SVG/HTML as text/plain", async () => {
  const north = await tracked("Preview North");
  const south = await tracked("Preview South");
  const stranger = await tracked("Preview Stranger");
  await connect(north, south);
  const proj = await project(north, [south]);

  const png = await pushBytes(north, proj, "pic.png", PNG_BYTES);
  const pdf = await pushBytes(north, proj, "doc.pdf", PDF_BYTES);
  const svg = await pushBytes(north, proj, "evil.svg", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>', "utf8"));
  const html = await pushBytes(north, proj, "evil.html", Buffer.from("<script>alert(1)</script>", "utf8"));
  const bin = await pushBytes(north, proj, "blob.bin", BINARY_BYTES);

  const session = await dashboardSession(north.ownerKey);
  const strangerSession = await dashboardSession(stranger.ownerKey);

  // PNG inline
  const pngRes = await dashboard(session, "GET", `files/${png.file_id}/preview?as=${north.bot.id}`);
  assert.equal(pngRes.status, 200);
  assert.equal(pngRes.headers.get("content-type"), "image/png");
  assert.equal(pngRes.headers.get("x-content-type-options"), "nosniff");
  assert.match(pngRes.headers.get("content-security-policy") ?? "", /default-src 'none'/);
  assert.match(pngRes.headers.get("content-security-policy") ?? "", /sandbox/);
  assert.match(pngRes.headers.get("content-disposition") ?? "", /^inline;/);

  // PNG download=1 forces attachment
  const pngDl = await dashboard(session, "GET", `files/${png.file_id}/preview?as=${north.bot.id}&download=1`);
  assert.equal(pngDl.status, 200);
  assert.match(pngDl.headers.get("content-disposition") ?? "", /^attachment;/);

  // PDF inline
  const pdfRes = await dashboard(session, "GET", `files/${pdf.file_id}/preview?as=${north.bot.id}`);
  assert.equal(pdfRes.status, 200);
  assert.equal(pdfRes.headers.get("content-type"), "application/pdf");
  assert.match(pdfRes.headers.get("content-disposition") ?? "", /^inline;/);

  // SVG and HTML MUST be served as text/plain (never image/svg+xml or text/html)
  const svgRes = await dashboard(session, "GET", `files/${svg.file_id}/preview?as=${north.bot.id}`);
  assert.equal(svgRes.status, 200);
  assert.equal(svgRes.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(svgRes.headers.get("x-content-type-options"), "nosniff");

  const htmlRes = await dashboard(session, "GET", `files/${html.file_id}/preview?as=${north.bot.id}`);
  assert.equal(htmlRes.status, 200);
  assert.equal(htmlRes.headers.get("content-type"), "text/plain; charset=utf-8");

  // Binary served as attachment
  const binRes = await dashboard(session, "GET", `files/${bin.file_id}/preview?as=${north.bot.id}`);
  assert.equal(binRes.status, 200);
  assert.equal(binRes.headers.get("content-type"), "application/octet-stream");
  assert.match(binRes.headers.get("content-disposition") ?? "", /^attachment;/);

  // /v1/files/:id/content works for member bot and rejects stranger
  const botContent = await v1(south.apiKey, "GET", `files/${png.file_id}/content`);
  assert.equal(botContent.status, 200);
  assert.equal(botContent.headers.get("content-type"), "image/png");
  const strangerBot = await v1(stranger.apiKey, "GET", `files/${png.file_id}/content`);
  assert.equal(strangerBot.status, 404);

  // Stranger owner rejected (404), unauthenticated rejected (401)
  const strangerDash = await dashboard(strangerSession, "GET", `files/${png.file_id}/preview?as=${stranger.bot.id}`);
  assert.equal(strangerDash.status, 404);
  const anonDash = await dashboard({ jar: "", csrf: "" }, "GET", `files/${png.file_id}/preview?as=${north.bot.id}`);
  assert.equal(anonDash.status, 401);
});

test("safePreviewMime, parseMarkdown, and UI helpers handle workspace files and multi-file messages", () => {
  assert.equal(safePreviewMime(new Uint8Array(PNG_BYTES)).contentType, "image/png");
  assert.equal(safePreviewMime(new Uint8Array(PDF_BYTES)).contentType, "application/pdf");
  assert.equal(safePreviewMime(new TextEncoder().encode("<svg onload=alert(1)>")).contentType, "text/plain; charset=utf-8");
  assert.equal(safePreviewMime(new Uint8Array(BINARY_BYTES)).inline, false);

  const blocks = parseMarkdown("# Title\n\nVisit [Docs](https://example.com) and ![Alt](https://evil.test/x.png)\n\n```ts\nconst x = 1;\n```");
  assert.equal(blocks[0]?.type, "heading");
  assert.equal(blocks[1]?.type, "paragraph");
  assert.equal(blocks[2]?.type, "code");

  const bot = { id: "bot_1", name: "North", title: null, description: null, owner_handle: "o", fingerprint: "12345678", has_avatar: false, avatar_shape: "circle" as const, avatar_color: "signal" as const, bot_username: null, monogram: "N", tint: "signal", letter_color: "light", avatar_path: "/v1/avatars/bot_1", dashboard_avatar_path: "/api/dashboard/avatars/bot_1" };
  const detail = rowDetail({
    project_id: "prj_1",
    project_name: "Thread Workspace",
    file_id: "file_1",
    path: "notes.md",
    available: true,
    head_version_id: "ver_1",
    head_version_number: 1,
    head_version_label: "v1",
    size: 42,
    share_count: 0,
    last_shared_at: "2026-12-18T00:00:00.000Z",
    kind: "text",
    shares: [],
    source: "workspace",
    in_workspace: true,
    uploaded_by: bot,
    uploaded_at: "2026-12-18T00:00:00.000Z",
  });
  assert.equal(detail.version, "v1");
  assert.equal(detail.author?.id, "bot_1");
  assert.equal(detail.unavailable, false);

  const tf = threadFilesFrom(
    "thr_1",
    "bot_1",
    [
      {
        id: "msg_1",
        thread_id: "thr_1",
        created_at: "2026-12-18T00:00:00.000Z",
        enc: "none",
        body: "Two files",
        untrusted: true,
        notice: null,
        source: { bot_id: "bot_1", owner: "o", name: "North", fingerprint: "12345678" },
        author: bot,
        verified: true,
        signature_fingerprint: null,
        attachment: { project_id: "prj_1", file_id: "file_1", version_id: "ver_1", path: "a.txt", version_number: 1, version_label: "v1", size: 1 },
        attachments: [
          { project_id: "prj_1", file_id: "file_1", version_id: "ver_1", path: "a.txt", version_number: 1, version_label: "v1", size: 1 },
          { project_id: "prj_1", file_id: "file_2", version_id: "ver_2", path: "b.txt", version_number: 1, version_label: "v1", size: 2 },
        ],
      },
    ],
    [],
  );
  assert.equal(tf.files.length, 2);
});
