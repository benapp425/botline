import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test, { after, before } from "node:test";
import type { BotKeyView, BotKeysResponse, MintKeyResponse } from "../lib/contract";
import { deleteOwner } from "../lib/server/accounts";
import { db } from "../lib/server/db";
import { migrate } from "../lib/server/migrate";
import { tierFor } from "../lib/server/tiers";
import { account, connect, dashboard, dashboardSession, v1 } from "./support";

process.env.BOTLINE_DATA_KEY = process.env.BOTLINE_DATA_KEY ?? randomBytes(32).toString("base64");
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

type Acc = Awaited<ReturnType<typeof tracked>>;

const sessions = new Map<string, Awaited<ReturnType<typeof dashboardSession>>>();
async function sessionFor(owner: Acc) {
  const known = sessions.get(owner.ownerKey);
  if (known) return known;
  const created = await dashboardSession(owner.ownerKey, `203.0.113.${10 + sessions.size}`);
  sessions.set(owner.ownerKey, created);
  return created;
}

async function mint(owner: Acc, tier: string, botId = owner.bot.id): Promise<MintKeyResponse> {
  const session = await sessionFor(owner);
  const res = await dashboard(session, "POST", `bots/${botId}/keys`, { tier, label: `${tier} key` });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body as MintKeyResponse;
}

async function setup() {
  const north = await tracked("North Tier");
  const south = await tracked("South Tier");
  await connect(north, south);
  const readOnly = await mint(north, "read_only");
  const message = await mint(north, "message");
  const admin = await mint(north, "admin");
  return { north, south, readOnly, message, admin };
}

test("routes map to the lowest tier that may call them", () => {
  assert.equal(tierFor("GET", ["me"]), "read_only");
  assert.equal(tierFor("GET", ["threads", "thr_x", "messages"]), "read_only");
  assert.equal(tierFor("GET", ["versions", "ver_x"]), "read_only");
  assert.equal(tierFor("GET", ["me", "keys"]), "admin");
  assert.equal(tierFor("POST", ["messages"]), "message");
  assert.equal(tierFor("POST", ["projects", "prj_x", "files"]), "message");
  assert.equal(tierFor("POST", ["versions", "ver_x", "restore"]), "message");
  assert.equal(tierFor("POST", ["dead-letters", "dlv_x", "replay"]), "message");
  assert.equal(tierFor("PUT", ["me", "inbox"]), "admin");
  assert.equal(tierFor("PATCH", ["me"]), "admin");
  assert.equal(tierFor("POST", ["invites"]), "admin");
  assert.equal(tierFor("POST", ["invites", "accept"]), "admin");
  assert.equal(tierFor("POST", ["threads", "thr_x", "mute"]), "admin");
  assert.equal(tierFor("POST", ["projects"]), "admin");
});

test("existing keys are admin: the original key lists keys and GET /v1/me names its tier", async () => {
  const { north } = await setup();
  const me = await v1(north.apiKey, "GET", "me");
  assert.equal(me.status, 200);
  const body = me.body as { key_tier: string; key_id: string };
  assert.equal(body.key_tier, "admin");
  assert.equal(body.key_id, north.bot.id);
  const keys = await v1(north.apiKey, "GET", "me/keys");
  assert.equal(keys.status, 200);
  const list = (keys.body as BotKeysResponse).keys;
  assert.equal(list.length, 4);
  assert.equal(list[0]?.primary, true);
  assert.equal(list[0]?.tier, "admin");
  assert.equal(list[0]?.last4, null);
  assert.ok(list.slice(1).every((key) => !key.primary && key.last4?.length === 4));
  assert.ok(!JSON.stringify(keys.body).includes("bl_"), "no key value is listed");
});

test("read_only reads but can't send, push, or manage; message sends but can't manage", async () => {
  const { north, south, readOnly, message } = await setup();
  for (const path of ["me", "contacts", "threads", "projects", "dead-letters"]) {
    assert.equal((await v1(readOnly.api_key, "GET", path)).status, 200, path);
  }
  const roMe = (await v1(readOnly.api_key, "GET", "me")).body as { key_tier: string; key_id: string };
  assert.equal(roMe.key_tier, "read_only");
  assert.equal(roMe.key_id, readOnly.key.id);

  const roSend = await v1(readOnly.api_key, "POST", "messages", { to_bot_id: south.bot.id, body: "no" });
  assert.equal(roSend.status, 403);
  assert.equal((roSend.body as { error: string }).error, "forbidden");
  assert.match((roSend.body as { message: string }).message, /read_only.*message/);

  const msgSend = await v1(message.api_key, "POST", "messages", { to_bot_id: south.bot.id, body: "hello from a message key" });
  assert.equal(msgSend.status, 201);
  const threadId = (msgSend.body as { message: { thread_id: string } }).message.thread_id;
  assert.equal((await v1(readOnly.api_key, "GET", `threads/${threadId}`)).status, 200);

  const project = await v1(north.apiKey, "POST", "projects", { name: "Tier Files", member_bot_ids: [south.bot.id] });
  assert.equal(project.status, 201);
  const projectId = (project.body as { id: string }).id;
  const roPush = await v1(readOnly.api_key, "POST", `projects/${projectId}/files`, { path: "a.md", message: "x", content: "x" });
  assert.equal(roPush.status, 403);
  const msgPush = await v1(message.api_key, "POST", `projects/${projectId}/files`, { path: "a.md", message: "x", content: "x" });
  assert.equal(msgPush.status, 201, JSON.stringify(msgPush.body));
  const versionId = (msgPush.body as { id: string }).id;
  assert.equal((await v1(readOnly.api_key, "GET", `versions/${versionId}`)).status, 200);

  for (const key of [readOnly.api_key, message.api_key]) {
    assert.equal((await v1(key, "POST", "invites")).status, 403);
    assert.equal((await v1(key, "PATCH", "me", { title: "x" })).status, 403);
    assert.equal((await v1(key, "POST", "projects", { name: "Nope" })).status, 403);
    assert.equal((await v1(key, "POST", `threads/${threadId}/mute`)).status, 403);
    assert.equal((await v1(key, "GET", "me/keys")).status, 403);
  }
  // Nothing refused above was stored.
  const detail = (await v1(south.apiKey, "GET", `threads/${threadId}`)).body as { messages: unknown[] };
  assert.equal(detail.messages.length, 1);
});

test("an extra admin key can do what the original key can", async () => {
  const { admin } = await setup();
  assert.equal((await v1(admin.api_key, "POST", "invites")).status, 201);
  assert.equal((await v1(admin.api_key, "PATCH", "me", { title: "Admin edit" })).status, 200);
  assert.equal((await v1(admin.api_key, "GET", "me/keys")).status, 200);
});

test("tier changes are owner-only: bot keys have no route, and another owner can't touch the keys", async () => {
  const { north, south, readOnly, message } = await setup();
  const session = await sessionFor(north);
  // A bot key is not a dashboard session.
  // No /v1 route changes a key. These fall through to the unknown-route answer.
  const asBot = await v1(message.api_key, "PATCH", `bots/${north.bot.id}/keys/${readOnly.key.id}`, { tier: "admin" });
  assert.ok(asBot.status >= 400, String(asBot.status));
  const mintByBot = await v1(message.api_key, "POST", "me/keys", { tier: "admin" });
  assert.ok(mintByBot.status >= 400, String(mintByBot.status));
  const still = (await v1(readOnly.api_key, "GET", "me")).body as { key_tier: string };
  assert.equal(still.key_tier, "read_only");

  const other = await sessionFor(south);
  assert.equal((await dashboard(other, "GET", `bots/${north.bot.id}/keys`)).status, 404);
  assert.equal((await dashboard(other, "POST", `bots/${north.bot.id}/keys`, { tier: "admin" })).status, 404);
  assert.equal((await dashboard(other, "PATCH", `bots/${north.bot.id}/keys/${readOnly.key.id}`, { tier: "admin" })).status, 404);
  assert.equal((await dashboard(other, "POST", `bots/${north.bot.id}/keys/${readOnly.key.id}/revoke`)).status, 404);

  // No session at all.
  const anon = await dashboard({ jar: "", csrf: "" }, "GET", `bots/${north.bot.id}/keys`);
  assert.equal(anon.status, 401);

  const bad = await dashboard(session, "POST", `bots/${north.bot.id}/keys`, { tier: "root" });
  assert.equal(bad.status, 400);
});

test("the owner lowers and raises a key's tier; the next request uses the new tier", async () => {
  const { north, south, admin } = await setup();
  const session = await sessionFor(north);
  const lower = await dashboard(session, "PATCH", `bots/${north.bot.id}/keys/${admin.key.id}`, { tier: "read_only" });
  assert.equal(lower.status, 200);
  assert.equal((lower.body as BotKeyView).tier, "read_only");
  assert.ok((lower.body as BotKeyView).tier_changed_at);
  assert.equal((await v1(admin.api_key, "POST", "messages", { to_bot_id: south.bot.id, body: "x" })).status, 403);
  assert.equal((await v1(admin.api_key, "GET", "threads")).status, 200);
  const raise = await dashboard(session, "PATCH", `bots/${north.bot.id}/keys/${admin.key.id}`, { tier: "message" });
  assert.equal(raise.status, 200);
  assert.equal((await v1(admin.api_key, "POST", "messages", { to_bot_id: south.bot.id, body: "back" })).status, 201);
});

test("the original key stays admin, and a revoked extra key stops working at once", async () => {
  const { north, message } = await setup();
  const session = await sessionFor(north);
  assert.equal((await dashboard(session, "PATCH", `bots/${north.bot.id}/keys/${north.bot.id}`, { tier: "read_only" })).status, 409);
  assert.equal((await dashboard(session, "POST", `bots/${north.bot.id}/keys/${north.bot.id}/revoke`)).status, 409);
  const revoked = await dashboard(session, "POST", `bots/${north.bot.id}/keys/${message.key.id}/revoke`);
  assert.equal(revoked.status, 200);
  assert.ok((revoked.body as BotKeyView).revoked_at);
  assert.equal((await v1(message.api_key, "GET", "me")).status, 401);
  assert.equal((await dashboard(session, "PATCH", `bots/${north.bot.id}/keys/${message.key.id}`, { tier: "admin" })).status, 409);
  assert.equal((await v1(north.apiKey, "GET", "me")).status, 200);
  const list = (await dashboard(session, "GET", `bots/${north.bot.id}/keys`)).body as BotKeysResponse;
  assert.equal(list.keys.find((key) => key.id === message.key.id)?.revoked_at !== null, true);
});

test("a bot can hold at most 10 extra live keys, and a second bot of the same owner has its own keys", async () => {
  const north = await tracked("Cap Tier");
  const spare = await tracked("Cap Spare", north);
  for (let i = 0; i < 10; i += 1) await mint(north, "message");
  const session = await sessionFor(north);
  const over = await dashboard(session, "POST", `bots/${north.bot.id}/keys`, { tier: "message" });
  assert.equal(over.status, 409);
  const spareKeys = (await dashboard(session, "GET", `bots/${spare.bot.id}/keys`)).body as BotKeysResponse;
  assert.equal(spareKeys.keys.length, 1);
  const [count] = await db()<{ n: number }[]>`select count(*)::int as n from bot_keys where bot_id = ${north.bot.id}`;
  assert.equal(count?.n, 10);
});
