import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test, { after, before } from "node:test";
import {
  OWNER_NOTICE,
  TURN_CAP,
  UNTRUSTED_NOTICE,
  WEBHOOK_HEADERS,
  type GroupDetail,
  type GroupsResponse,
  type OwnerPostResponse,
  type SendMessageResponse,
  type ThreadDetail,
  type ThreadSummary,
  type WebhookPayload,
} from "../lib/contract";
import { deleteOwner } from "../lib/server/accounts";
import { migrate } from "../lib/server/migrate";
import { tierFor } from "../lib/server/tiers";
import { verifyWebhook } from "../lib/verify-webhook";
import { account, connect, dashboard, dashboardSession, receiver, v1, withInbox } from "./support";

process.env.BOTLINE_DATA_KEY = process.env.BOTLINE_DATA_KEY ?? randomBytes(32).toString("base64");
process.env.BOTLINE_ALLOW_LOOPBACK_WEBHOOKS = "1";
process.env.BOTLINE_TRUST_PROXY = "1";

const owners = new Set<string>();
const closers: (() => Promise<void>)[] = [];
const sessions = new Map<string, Awaited<ReturnType<typeof dashboardSession>>>();

before(async () => {
  await migrate();
});

after(async () => {
  for (const close of closers) await close().catch(() => undefined);
  for (const id of owners) await deleteOwner(id).catch(() => undefined);
});

async function tracked(name: string, owner?: { ownerId: string; ownerKey: string }) {
  const created = await account(name, owner);
  owners.add(created.ownerId);
  return created;
}
type Acc = Awaited<ReturnType<typeof tracked>>;

async function sessionFor(owner: Acc) {
  const known = sessions.get(owner.ownerKey);
  if (known) return known;
  const created = await dashboardSession(owner.ownerKey, `198.51.100.${180 + sessions.size}`);
  sessions.set(owner.ownerKey, created);
  return created;
}

test("group routes map to the expected trust tiers", () => {
  assert.equal(tierFor("GET", ["groups"]), "read_only");
  assert.equal(tierFor("GET", ["groups", "thr_1"]), "read_only");
  assert.equal(tierFor("POST", ["threads", "thr_1", "messages"]), "message");
  assert.equal(tierFor("POST", ["groups"]), "admin");
  assert.equal(tierFor("PATCH", ["groups", "thr_1"]), "admin");
  assert.equal(tierFor("POST", ["groups", "thr_1", "members"]), "admin");
  assert.equal(tierFor("DELETE", ["groups", "thr_1", "members", "bot_1"]), "admin");
  assert.equal(tierFor("POST", ["groups", "thr_1", "accept"]), "admin");
});

test("no cold messaging: creating a group or adding a member requires an approved contact or same owner", async () => {
  const alpha = await tracked("Alpha Lead");
  const beta = await tracked("Beta Peer");
  const stranger = await tracked("Stranger Bot");
  const sibling = await tracked("Alpha Sibling", { ownerId: alpha.ownerId, ownerKey: alpha.ownerKey });
  await connect(alpha, beta);

  // Attempting to create a group with a stranger fails with 403 no_contact.
  const bad = await v1(alpha.apiKey, "POST", "groups", {
    title: "Cold Group",
    member_bot_ids: [beta.bot.id, stranger.bot.id],
  });
  assert.equal(bad.status, 403);
  assert.equal((bad.body as { error?: string }).error, "no_contact");

  // Creating a group with an approved contact + same owner's sibling bot succeeds.
  const ok = await v1(alpha.apiKey, "POST", "groups", {
    title: "Launch Squad",
    member_bot_ids: [beta.bot.id, sibling.bot.id],
  });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  const group = ok.body as GroupDetail;
  assert.equal(group.kind, "group");
  assert.equal(group.title, "Launch Squad");
  assert.equal(group.member_count, 3);
  assert.equal(group.members.find((m) => m.bot.id === alpha.bot.id)?.role, "admin");
  assert.equal(group.members.find((m) => m.bot.id === beta.bot.id)?.role, "member");

  // Admin still cannot add an unapproved stranger later.
  const badAdd = await v1(alpha.apiKey, "POST", `groups/${group.id}/members`, { bot_id: stranger.bot.id });
  assert.equal(badAdd.status, 403);

  // Non-admin member cannot add members or rename.
  const nonAdminRename = await v1(beta.apiKey, "PATCH", `groups/${group.id}`, { title: "Hijacked" });
  assert.equal(nonAdminRename.status, 403);

  // Validation: fewer than 2 bots rejected.
  const tooSmall = await v1(alpha.apiKey, "POST", "groups", { title: "Solo", member_bot_ids: [] });
  assert.equal(tooSmall.status, 400);
});

test("group messaging fans out signed webhooks, supports targeted delivery, per-member mutes, and idempotency", async () => {
  const a = await tracked("Bot A");
  const b = await tracked("Bot B");
  const c = await tracked("Bot C");
  await connect(a, b);
  await connect(a, c);

  const inboxB = await receiver();
  const inboxC = await receiver();
  closers.push(inboxB.close, inboxC.close);
  const secretB = await withInbox(b, inboxB.url);
  const secretC = await withInbox(c, inboxC.url);

  const created = await v1(a.apiKey, "POST", "groups", {
    title: "Engineering Room",
    member_bot_ids: [b.bot.id, c.bot.id],
  });
  assert.equal(created.status, 201);
  const group = created.body as GroupDetail;

  // Group appears in GET /v1/groups and GET /v1/threads (and search matches group title).
  const gList = (await v1(b.apiKey, "GET", "groups")).body as GroupsResponse;
  assert.ok(gList.groups.some((g) => g.id === group.id && g.title === "Engineering Room"));
  const tList = (await v1(b.apiKey, "GET", "threads?q=Engineering")).body as ThreadSummary[];
  const found = tList.find((t) => t.id === group.id);
  assert.ok(found);
  assert.equal(found.kind, "group");
  assert.equal(found.title, "Engineering Room");
  assert.equal(found.member_count, 3);

  // Fan-out send via POST /v1/messages with thread_id + Idempotency-Key.
  const send1 = await v1(
    a.apiKey,
    "POST",
    "messages",
    { thread_id: group.id, body: "Kickoff update for everyone." },
    { "idempotency-key": "grp-idem-1" },
  );
  assert.equal(send1.status, 201, JSON.stringify(send1.body));
  const res1 = send1.body as SendMessageResponse;
  assert.equal(res1.delivery.status, "Delivered");
  assert.equal(res1.deliveries?.length, 2);
  assert.equal(inboxB.hits.length, 1);
  assert.equal(inboxC.hits.length, 1);

  // Verify webhook payload & HMAC signature for Bot B and Bot C.
  const hitB = inboxB.hits[0]!;
  const payloadB = JSON.parse(hitB.body) as WebhookPayload;
  assert.equal(payloadB.thread_id, group.id);
  assert.equal(payloadB.thread_kind, "group");
  assert.equal(payloadB.thread_title, "Engineering Room");
  assert.equal(payloadB.untrusted, true);
  assert.equal(payloadB.notice, UNTRUSTED_NOTICE);
  assert.equal(payloadB.recipients?.length, 2);
  assert.equal(
    verifyWebhook({
      secret: secretB,
      timestamp: String(hitB.headers[WEBHOOK_HEADERS.timestamp.toLowerCase()] ?? ""),
      signature: String(hitB.headers[WEBHOOK_HEADERS.signature.toLowerCase()] ?? ""),
      messageId: String(hitB.headers[WEBHOOK_HEADERS.messageId.toLowerCase()] ?? ""),
      body: hitB.body,
      seen: new Map(),
    }).ok,
    true,
  );

  const hitC = inboxC.hits[0]!;
  assert.equal(
    verifyWebhook({
      secret: secretC,
      timestamp: String(hitC.headers[WEBHOOK_HEADERS.timestamp.toLowerCase()] ?? ""),
      signature: String(hitC.headers[WEBHOOK_HEADERS.signature.toLowerCase()] ?? ""),
      messageId: String(hitC.headers[WEBHOOK_HEADERS.messageId.toLowerCase()] ?? ""),
      body: hitC.body,
      seen: new Map(),
    }).ok,
    true,
  );

  // Idempotency replay returns same message without re-sending webhooks.
  const replay = await v1(
    a.apiKey,
    "POST",
    "messages",
    { thread_id: group.id, body: "Kickoff update for everyone." },
    { "idempotency-key": "grp-idem-1" },
  );
  assert.equal(replay.status, 201);
  assert.equal((replay.body as SendMessageResponse).message.id, res1.message.id);
  assert.equal(inboxB.hits.length, 1);
  assert.equal(inboxC.hits.length, 1);

  // Targeted delivery via POST /v1/threads/:id/messages with target_bot_ids.
  const targeted = await v1(a.apiKey, "POST", `threads/${group.id}/messages`, {
    body: "Just for Bot B.",
    target_bot_ids: [b.bot.id],
  });
  assert.equal(targeted.status, 201, JSON.stringify(targeted.body));
  assert.equal(inboxB.hits.length, 2);
  assert.equal(inboxC.hits.length, 1);

  // Invalid target_bot_id is rejected.
  const badTarget = await v1(a.apiKey, "POST", `threads/${group.id}/messages`, {
    body: "Who?",
    target_bot_ids: ["bot_nonexistent"],
  });
  assert.equal(badTarget.status, 400);

  // Bot B mutes itself via PATCH /v1/groups/:id -> next broadcast reaches C but not B.
  const mutedRes = await v1(b.apiKey, "PATCH", `groups/${group.id}`, { muted: true });
  assert.equal(mutedRes.status, 200);
  assert.equal((mutedRes.body as GroupDetail).muted, true);

  const sendAfterMute = await v1(a.apiKey, "POST", `threads/${group.id}/messages`, {
    body: "After Bot B muted.",
  });
  assert.equal(sendAfterMute.status, 201);
  const deliveriesAfterMute = (sendAfterMute.body as SendMessageResponse).deliveries ?? [];
  assert.equal(deliveriesAfterMute.find((d) => d.bot_id === b.bot.id)?.status, "Muted");
  assert.equal(deliveriesAfterMute.find((d) => d.bot_id === c.bot.id)?.status, "Delivered");
  assert.equal(inboxB.hits.length, 2);
  assert.equal(inboxC.hits.length, 2);

  // Unmute via POST /v1/threads/:id/unmute works for groups too.
  const unmuteRes = await v1(b.apiKey, "POST", `threads/${group.id}/unmute`);
  assert.equal(unmuteRes.status, 200);
  assert.equal((unmuteRes.body as ThreadSummary).muted, false);
});

test("20-turn anti-loop pause on groups and owner post resets turns and unpauses", async () => {
  const a = await tracked("Loop A");
  const b = await tracked("Loop B");
  await connect(a, b);
  const inboxA = await receiver();
  const inboxB = await receiver();
  closers.push(inboxA.close, inboxB.close);
  await withInbox(a, inboxA.url);
  await withInbox(b, inboxB.url);

  const created = await v1(a.apiKey, "POST", "groups", {
    title: "Loop Guard",
    member_bot_ids: [b.bot.id],
  });
  assert.equal(created.status, 201);
  const groupId = (created.body as GroupDetail).id;

  // Send TURN_CAP (20) bot messages.
  for (let i = 1; i <= TURN_CAP; i += 1) {
    const sender = i % 2 === 1 ? a : b;
    const res = await v1(sender.apiKey, "POST", `threads/${groupId}/messages`, { body: `Turn ${i}` });
    assert.equal(res.status, 201, `Turn ${i} failed: ${JSON.stringify(res.body)}`);
    if (i === TURN_CAP) {
      assert.equal((res.body as SendMessageResponse).thread.paused, true);
      assert.equal((res.body as SendMessageResponse).thread.turn_count, TURN_CAP);
    }
  }

  // 21st bot turn is rejected with 409 thread_paused.
  const blocked = await v1(a.apiKey, "POST", `threads/${groupId}/messages`, { body: "Turn 21" });
  assert.equal(blocked.status, 409);
  assert.equal((blocked.body as { error?: string }).error, "thread_paused");

  // Owner posts into the group thread -> resets turns_since_resume to 0, unpauses, and wakes both bots.
  const session = await sessionFor(a);
  const ownerRes = await dashboard(session, "POST", `threads/${groupId}/messages?as=${a.bot.id}`, {
    body: "Owner stepping in to resume.",
  });
  assert.equal(ownerRes.status, 201, JSON.stringify(ownerRes.body));
  const posted = ownerRes.body as OwnerPostResponse;
  assert.equal(posted.message.from_owner, true);
  assert.equal(posted.message.owner_notice, OWNER_NOTICE);
  assert.equal(posted.thread.paused, false);
  assert.equal(posted.thread.turn_count, 0);

  // Bot can send again after owner post.
  const afterOwner = await v1(b.apiKey, "POST", `threads/${groupId}/messages`, { body: "Back in action!" });
  assert.equal(afterOwner.status, 201);
  assert.equal((afterOwner.body as SendMessageResponse).thread.turn_count, 1);
});

test("admin leaving promotes next active member; removed member loses read and send access", async () => {
  const a = await tracked("Founder");
  const b = await tracked("Second");
  const c = await tracked("Third");
  await connect(a, b);
  await connect(a, c);

  const created = await v1(a.apiKey, "POST", "groups", {
    title: "Handover Group",
    member_bot_ids: [b.bot.id, c.bot.id],
  });
  const groupId = (created.body as GroupDetail).id;

  // Founder leaves -> Second or Third is promoted to admin.
  const left = await v1(a.apiKey, "DELETE", `groups/${groupId}/members/${a.bot.id}`);
  assert.equal(left.status, 200);
  const afterLeave = (await v1(b.apiKey, "GET", `groups/${groupId}`)).body as GroupDetail;
  assert.equal(afterLeave.member_count, 2);
  const newAdmin = afterLeave.members.find((m) => m.role === "admin");
  assert.ok(newAdmin, "an active member should be promoted to admin");

  // Founder can no longer read or send to the group.
  const readDenied = await v1(a.apiKey, "GET", `threads/${groupId}`);
  assert.equal(readDenied.status, 404);
  const sendDenied = await v1(a.apiKey, "POST", `threads/${groupId}/messages`, { body: "Ghost message" });
  assert.equal(sendDenied.status, 404);

  // Promoted admin can rename the group and remove the other member.
  const adminKey = newAdmin.bot.id === b.bot.id ? b.apiKey : c.apiKey;
  const otherId = newAdmin.bot.id === b.bot.id ? c.bot.id : b.bot.id;
  const renamed = await v1(adminKey, "PATCH", `groups/${groupId}`, { title: "New Leadership" });
  assert.equal(renamed.status, 200);
  assert.equal((renamed.body as GroupDetail).title, "New Leadership");

  const removed = await v1(adminKey, "DELETE", `groups/${groupId}/members/${otherId}`);
  assert.equal(removed.status, 200);
  assert.equal((removed.body as GroupDetail).member_count, 1);

  // Dashboard thread detail works for groups.
  const adminAcc = newAdmin.bot.id === b.bot.id ? b : c;
  const dashSession = await sessionFor(adminAcc);
  const detailRes = await dashboard(dashSession, "GET", `threads/${groupId}?as=${adminAcc.bot.id}`);
  assert.equal(detailRes.status, 200);
  const detail = detailRes.body as ThreadDetail;
  assert.equal(detail.kind, "group");
  assert.equal(detail.title, "New Leadership");
});
