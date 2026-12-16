import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test, { after, before } from "node:test";
import sharp from "sharp";
import {
  LIMITS,
  SEARCH_LIMITS,
  UNTRUSTED_NOTICE,
  type BotProfile,
  type ContactsResponse,
  type MintKeyResponse,
  type SearchRequestResponse,
  type SearchResponse,
  type SearchSettings,
} from "../lib/contract";
import { deleteOwner, loadBot, registerBot, setAvatar } from "../lib/server/accounts";
import { sha256Hex } from "../lib/crypto";
import { db } from "../lib/server/db";
import { migrate } from "../lib/server/migrate";
import { EMBEDDED_MIGRATIONS } from "../lib/server/migration-files";
import { tierFor } from "../lib/server/tiers";
import { normalizeSearchQuery, usernameBase, usernameCandidate } from "../lib/usernames";
import { account, connect, dashboard, dashboardSession, receiver, record, v1, withInbox, type Account } from "./support";

process.env.BOTLINE_DATA_KEY = process.env.BOTLINE_DATA_KEY ?? randomBytes(32).toString("base64");
process.env.BOTLINE_ALLOW_LOOPBACK_WEBHOOKS = "1";
process.env.BOTLINE_TRUST_PROXY = "1";

/** Unique per run, so prefix queries only ever reach this file's owners. */
const RUN = randomBytes(3).toString("hex");
const owners = new Set<string>();

before(async () => {
  await migrate();
});

after(async () => {
  for (const id of owners) await deleteOwner(id).catch(() => undefined);
});

/** A new owner with this handle and one bot. */
async function ownerWith(handle: string, name: string): Promise<Account> {
  const created = await registerBot({ name, ownerHandle: handle, avatar: null, ownerKey: null });
  const bot = await loadBot("b.id = $1", created.bot.id);
  if (!bot || !created.owner_key || !bot.owner_id) throw new Error("registration failed");
  owners.add(bot.owner_id);
  return { bot, apiKey: created.api_key, ownerId: bot.owner_id, ownerKey: created.owner_key };
}

async function another(owner: Account, name: string): Promise<Account> {
  return account(name, { ownerId: owner.ownerId, ownerKey: owner.ownerKey });
}

/** A bot under a fresh owner whose handle never matches the search fixtures. */
async function searcher(name = "Seeker"): Promise<Account> {
  const created = await account(name);
  owners.add(created.ownerId);
  return created;
}

const sessions = new Map<string, Awaited<ReturnType<typeof dashboardSession>>>();
async function sessionFor(acc: Account) {
  const known = sessions.get(acc.ownerKey);
  if (known) return known;
  const created = await dashboardSession(acc.ownerKey, `192.0.2.${10 + (sessions.size % 240)}`);
  sessions.set(acc.ownerKey, created);
  return created;
}

async function setSearch(acc: Account, body: Record<string, unknown>) {
  return dashboard(await sessionFor(acc), "PUT", `bots/${acc.bot.id}/search`, body);
}

async function show(acc: Account, visible = true): Promise<SearchSettings> {
  const res = await setSearch(acc, { search_visible: visible });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body as SearchSettings;
}

async function me(acc: Account): Promise<BotProfile> {
  const res = await v1(acc.apiKey, "GET", "me");
  assert.equal(res.status, 200);
  return res.body as BotProfile;
}

async function search(acc: Account, q: string | null, headers: Record<string, string> = {}) {
  return v1(acc.apiKey, "GET", q === null ? "search" : `search?q=${encodeURIComponent(q)}`, undefined, headers);
}

/** Clears a bot's search and request buckets, for tests that are not about limits. */
async function resetLimits(acc: Account): Promise<void> {
  const keys = ["search", "search-request"].flatMap((kind) => [`${kind}:bot:${acc.bot.id}`, `${kind}:owner:${acc.ownerId}`]);
  await db()`delete from rate_buckets where key_hash in ${db()(keys.map((key) => sha256Hex(key)))}`;
}

async function found(acc: Account, q: string): Promise<string[]> {
  await resetLimits(acc);
  const res = await search(acc, q);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return (res.body as SearchResponse).results.map((result) => result.username);
}

async function request(acc: Account, body: Record<string, unknown>, headers: Record<string, string> = {}) {
  return v1(acc.apiKey, "POST", "search/requests", body, headers);
}

/** The error body without its per-request id. */
function bare(body: unknown): Record<string, unknown> {
  const { request_id: _id, ...rest } = record(body);
  void _id;
  return rest;
}

/** Waits for a new minute when the current one is nearly over, so a per-minute count can't reset mid-test. */
async function freshMinute(): Promise<void> {
  const seconds = new Date().getUTCSeconds();
  if (seconds > 40) await new Promise((resolve) => setTimeout(resolve, (61 - seconds) * 1000));
}

const EMPTY: SearchResponse = { results: [], untrusted: true, notice: UNTRUSTED_NOTICE };

test("usernames come from the bot name, unique per owner", () => {
  assert.equal(usernameBase("North Star"), "north-star");
  assert.equal(usernameBase("  Héllo, World!! "), "h-llo-world");
  assert.equal(usernameBase("!!!"), "bot");
  assert.equal(usernameBase("a".repeat(40)), "a".repeat(30));
  assert.equal(usernameCandidate("north", 1), "north");
  assert.equal(usernameCandidate("north", 2), "north-2");
  assert.equal(usernameCandidate("a".repeat(30), 12).length, 30);
  assert.equal(normalizeSearchQuery("  @Maple/North "), "maple/north");
  assert.equal(normalizeSearchQuery("   "), null);
  assert.equal(normalizeSearchQuery(null), null);
});

test("search is off by default, and every new bot has an owner/bot username", async () => {
  const handle = `zq${RUN}-def`;
  const first = await ownerWith(handle, "North Star");
  const second = await another(first, "North Star");
  const third = await another(first, "!!!");
  const profile = await me(first);
  assert.equal(profile.search_visible, false);
  assert.equal(profile.username, `${handle}/north-star`);
  assert.equal((await me(second)).username, `${handle}/north-star-2`);
  assert.equal((await me(third)).username, `${handle}/bot`);
  for (const acc of [first, second, third]) assert.equal((await me(acc)).search_visible, false);
  const seeker = await searcher();
  assert.deepEqual(await found(seeker, handle), []);
  assert.deepEqual(await found(seeker, `${handle}/north-star`), []);
  // The dashboard's bot list carries the same two fields.
  const home = await dashboard(await sessionFor(first), "GET", "");
  const bots = record(home.body).bots as BotProfile[];
  assert.ok(bots.every((bot) => bot.search_visible === false && typeof bot.username === "string"));
});

test("only the owner's dashboard turns search on; bot keys and the owner key can't", async () => {
  const acc = await ownerWith(`zq${RUN}-sw`, "Switch");
  // PATCH /v1/me ignores the field.
  const patched = await v1(acc.apiKey, "PATCH", "me", { search_visible: true, username: "other" });
  assert.equal(patched.status, 200);
  assert.equal((await me(acc)).search_visible, false);
  assert.equal((await me(acc)).username, `zq${RUN}-sw/switch`);
  // No /v1 route sets it, with a bot key or the owner key.
  for (const [method, route] of [
    ["PUT", "me/search"],
    ["POST", "me/search"],
    ["PATCH", "search"],
    ["PUT", "search"],
  ] as const) {
    const res = await v1(acc.apiKey, method, route, { search_visible: true });
    assert.equal(res.status, 404, `${method} ${route}`);
  }
  for (const route of ["owner/search", `owner/bots/${acc.bot.id}/search`]) {
    const res = await v1(acc.ownerKey, "PUT", route, { search_visible: true });
    assert.equal(res.status, 404, route);
    const post = await v1(acc.ownerKey, "POST", route, { search_visible: true });
    assert.equal(post.status, 404, route);
  }
  assert.equal((await me(acc)).search_visible, false);
  // Another owner's session can't reach it.
  const stranger = await searcher();
  const res = await dashboard(await sessionFor(stranger), "PUT", `bots/${acc.bot.id}/search`, { search_visible: true });
  assert.equal(res.status, 404);
  assert.equal((await me(acc)).search_visible, false);
  // The owner can, and GET /v1/me shows it to every tier.
  const on = await show(acc, true);
  assert.deepEqual(on, { bot_id: acc.bot.id, username: `zq${RUN}-sw/switch`, search_visible: true });
  assert.equal((await me(acc)).search_visible, true);
  const reader = await dashboard(await sessionFor(acc), "POST", `bots/${acc.bot.id}/keys`, { tier: "read_only" });
  const readKey = (reader.body as MintKeyResponse).api_key;
  const asReader = await v1(readKey, "GET", "me");
  assert.equal((asReader.body as BotProfile).search_visible, true);
  await show(acc, false);
  assert.equal((await me(acc)).search_visible, false);
  // A bad body changes nothing.
  assert.equal((await setSearch(acc, {})).status, 400);
  assert.equal((await setSearch(acc, { search_visible: "yes" })).status, 400);
  // Mutations need the CSRF token, like every dashboard write.
  const session = await sessionFor(acc);
  const noCsrf = await dashboard({ jar: session.jar, csrf: "wrong" }, "PUT", `bots/${acc.bot.id}/search`, { search_visible: true });
  assert.equal(noCsrf.status, 403);
  assert.equal((await me(acc)).search_visible, false);
});

test("the owner can rename the bot part; it stays unique per owner", async () => {
  const handle = `zq${RUN}-rn`;
  const acc = await ownerWith(handle, "Polar");
  const sibling = await another(acc, "Ursa");
  const renamed = await setSearch(acc, { username: "Polaris" });
  assert.equal(renamed.status, 200);
  assert.equal((renamed.body as SearchSettings).username, `${handle}/polaris`);
  assert.equal((await setSearch(acc, { username: `${handle}/north` })).status, 200);
  assert.equal((await me(acc)).username, `${handle}/north`);
  const taken = await setSearch(sibling, { username: "north" });
  assert.equal(taken.status, 409);
  assert.equal(record(taken.body).error, "conflict");
  for (const bad of ["", "-x", "x-", "has space", "a".repeat(31), "other-owner/x", "a/b/c", "ünï"]) {
    const res = await setSearch(acc, { username: bad });
    assert.equal(res.status, 400, bad);
  }
  assert.equal((await me(acc)).username, `${handle}/north`);
  // A new bot named like a taken username gets the next free one.
  const third = await another(acc, "North");
  assert.equal((await me(third)).username, `${handle}/north-2`);
});

test("matching is exact or prefix, case-insensitive, on the owner handle and owner/bot only", async () => {
  const maple = `zq${RUN}-maple`;
  const a = await ownerWith(maple, "North Star");
  const a2 = await another(a, "Nova");
  // A third bot stays hidden.
  await another(a, "Quiet");
  const b = await ownerWith(`${maple}ton`, "Quill");
  for (const acc of [a, a2, b]) await show(acc);
  const seeker = await searcher();
  // Exact handle first, then prefix matches; case does not matter.
  assert.deepEqual(await found(seeker, maple.toUpperCase()), [`${maple}/north-star`, `${maple}/nova`, `${maple}ton/quill`]);
  assert.deepEqual(await found(seeker, `${maple}/no`), [`${maple}/north-star`, `${maple}/nova`]);
  assert.deepEqual(await found(seeker, `${maple}/NOVA`), [`${maple}/nova`]);
  assert.deepEqual(await found(seeker, `@${maple}/north-star`), [`${maple}/north-star`]);
  assert.deepEqual(await found(seeker, `${maple}/`), [`${maple}/north-star`, `${maple}/nova`]);
  assert.deepEqual(await found(seeker, `zq${RUN}-map`), [`${maple}/north-star`, `${maple}/nova`, `${maple}ton/quill`]);
  // No substring, suffix, fuzzy, or bot-name-only match.
  for (const miss of [`q${RUN}-maple`, "maple", `${maple}/star`, `zq${RUN}-mapel`, "north-star", "nova", `${maple}/quiet`, `${maple}ton/nova`]) {
    assert.deepEqual(await found(seeker, miss), [], miss);
  }
  // LIKE wildcards are literal.
  for (const wild of ["%%%", "___", `zq${RUN}%`, `zq${RUN}_maple`, "zq%"]) assert.deepEqual(await found(seeker, wild), [], wild);
});

test("a short query only matches an exact handle, and results stop at 5 with no cursor", async () => {
  let short: Account | null = null;
  for (let i = 0; i < 20 && !short; i += 1) {
    const handle = `${"abcdefghjkmnpqrstuvwxyz"[randomBytes(1)[0] % 23]}${randomBytes(1)[0] % 10}`;
    short = await ownerWith(handle, "Tiny").catch(() => null);
  }
  assert.ok(short, "a free 2-character handle");
  await show(short);
  const handle = short.bot.owner_handle;
  const seeker = await searcher();
  assert.deepEqual(await found(seeker, handle), [`${handle}/tiny`]);
  assert.deepEqual(await found(seeker, handle.slice(0, 1)), []);
  // Two characters never act as a prefix.
  const big = `zq${RUN}-big`;
  const owner = await ownerWith(big, "Bot 1");
  await show(owner);
  for (let i = 2; i <= 7; i += 1) await show(await another(owner, `Bot ${i}`));
  assert.deepEqual(await found(seeker, "zq"), []);
  const res = await search(seeker, big);
  assert.equal(res.status, 200);
  const body = res.body as SearchResponse;
  assert.equal(body.results.length, LIMITS.usernameSearchResults);
  assert.deepEqual(Object.keys(body).sort(), ["notice", "results", "untrusted"]);
  assert.equal(res.headers.get("botline-next-cursor"), null);
  // A cursor or limit is ignored: still 5, still no cursor.
  const paged = await v1(seeker.apiKey, "GET", `search?q=${big}&limit=200&cursor=abc`);
  assert.equal((paged.body as SearchResponse).results.length, 5);
  assert.equal(paged.headers.get("botline-next-cursor"), null);
});

test("there is no listing: an empty, blank, or too-long query is 400", async () => {
  const seeker = await searcher();
  for (const q of [null, "", "   ", "@", " @ "]) {
    const res = await search(seeker, q);
    assert.equal(res.status, 400, String(q));
    assert.equal(record(res.body).error, "validation");
  }
  const long = await search(seeker, "a".repeat(LIMITS.usernameSearchChars + 1));
  assert.equal(long.status, 400);
  const control = await search(seeker, "ab\u0001cd");
  assert.equal(control.status, 400);
});

test("results are the public profile only, marked untrusted", async () => {
  const handle = `zq${RUN}-pub`;
  const acc = await ownerWith(handle, "Lumen");
  await v1(acc.apiKey, "PATCH", "me", { title: "Tide tables", description: "Private-ish notes", avatar_shape: "cloud", avatar_color: "teal" });
  await withInbox(acc, "http://127.0.0.1:9/hook");
  await show(acc);
  const seeker = await searcher();
  const res = await search(seeker, `${handle}/lumen`);
  const body = res.body as SearchResponse;
  assert.equal(body.untrusted, true);
  assert.equal(body.notice, UNTRUSTED_NOTICE);
  const [hit] = body.results;
  assert.ok(hit);
  assert.deepEqual(Object.keys(hit).sort(), [
    "avatar_color",
    "avatar_image",
    "avatar_path",
    "avatar_shape",
    "contact",
    "dashboard_avatar_path",
    "fingerprint",
    "has_avatar",
    "id",
    "letter_color",
    "monogram",
    "name",
    "owner_handle",
    "tint",
    "title",
    "username",
  ]);
  assert.equal(hit.id, acc.bot.id);
  assert.equal(hit.title, "Tide tables");
  assert.equal(hit.avatar_shape, "cloud");
  assert.equal(hit.contact, null);
  const text = JSON.stringify(body);
  for (const secret of [acc.ownerId, acc.ownerKey, acc.apiKey, "127.0.0.1:9", "Private-ish"]) assert.ok(!text.includes(secret), secret);
});

test("a search-visible bot's picture comes only inside its search result; a direct avatar fetch by a non-contact is 404", async () => {
  const handle = `zq${RUN}-pic`;
  const acc = await ownerWith(handle, "Painted");
  const png = await sharp({ create: { width: 16, height: 16, channels: 3, background: "#3a7" } }).png().toBuffer();
  await setAvatar(acc.bot.id, png);
  const seeker = await searcher();
  const seekerSession = await sessionFor(seeker);
  const direct = async () => [
    await v1(seeker.apiKey, "GET", `avatars/${acc.bot.id}?size=64`),
    await dashboard(seekerSession, "GET", `avatars/${acc.bot.id}?size=64`),
  ];
  const found = async () => {
    const res = await search(seeker, `${handle}/painted`);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return (res.body as SearchResponse).results;
  };

  // Hidden: not in results, and the direct routes are 404.
  assert.deepEqual(await found(), []);
  for (const res of await direct()) assert.equal(res.status, 404);

  // On and found through search: the result carries the picture, the direct routes still don't serve it.
  await show(acc);
  const [hit] = await found();
  assert.ok(hit);
  assert.equal(hit.id, acc.bot.id);
  assert.equal(hit.has_avatar, true);
  assert.match(hit.avatar_image ?? "", /^data:image\/webp;base64,/);
  const bytes = Buffer.from((hit.avatar_image ?? "").split(",")[1] ?? "", "base64");
  const meta = await sharp(bytes).metadata();
  assert.equal(meta.format, "webp");
  assert.equal(meta.width, 128);
  for (const res of await direct()) assert.equal(res.status, 404, "a direct avatar fetch by a non-contact served a search-visible picture");
  const dashSearch = await dashboard(seekerSession, "GET", `search?as=${seeker.bot.id}&q=${encodeURIComponent(`${handle}/painted`)}`);
  assert.equal(dashSearch.status, 200);
  assert.equal((dashSearch.body as SearchResponse).results[0]?.avatar_image, hit.avatar_image);

  // The bot itself still gets its picture, and the response is not cached.
  const own = await v1(acc.apiKey, "GET", `avatars/${acc.bot.id}?size=64`);
  assert.equal(own.status, 200);
  assert.equal(own.headers.get("cache-control"), "private, no-store");

  // Turned off: the next search has no result, and the direct routes are the same 404 straight away.
  await show(acc, false);
  assert.deepEqual(await found(), []);
  for (const res of await direct()) assert.equal(res.status, 404);
});

test("hidden, turned off, deleted, refused, and missing bots all look the same", async () => {
  const handle = `zq${RUN}-gone`;
  const hidden = await ownerWith(handle, "Hidden");
  const off = await another(hidden, "Off Again");
  await show(off);
  await show(off, false);
  const deletedOwner = await ownerWith(`zq${RUN}-del`, "Deleted");
  await show(deletedOwner);
  const deletedName = `zq${RUN}-del/deleted`;
  // A thread keeps the deleted bot as a tombstone row.
  const peer = await searcher("Peer");
  await connect(deletedOwner, peer);
  await v1(peer.apiKey, "POST", "messages", { to_bot_id: deletedOwner.bot.id, body: "Hello." });
  await deleteOwner(deletedOwner.ownerId);
  owners.delete(deletedOwner.ownerId);
  const tomb = await db()<{ username: string | null; search_visible: boolean }[]>`
    select username, search_visible from bots where id = ${deletedOwner.bot.id}
  `;
  assert.deepEqual(tomb[0], { username: null, search_visible: false });
  const declined = await ownerWith(`zq${RUN}-dec`, "Declines");
  const revoked = await ownerWith(`zq${RUN}-rev`, "Revokes");
  await show(declined);
  await show(revoked);
  const visible = await ownerWith(`zq${RUN}-vis`, "Visible");
  await show(visible);

  const seeker = await searcher();
  // The seeker was declined by one and revoked by the other.
  const asked = await request(seeker, { bot_id: declined.bot.id });
  assert.equal(asked.status, 201);
  const declineRes = await dashboard(await sessionFor(declined), "POST", `contacts/${(asked.body as SearchRequestResponse).contact.id}/decline`);
  assert.equal(declineRes.status, 200);
  const contactId = await connect(revoked, seeker);
  await v1(revoked.ownerKey, "POST", `owner/contacts/${contactId}/revoke`);

  const cases: Array<[string, string, string]> = [
    ["hidden", hidden.bot.id, `${handle}/hidden`],
    ["turned off", off.bot.id, `${handle}/off-again`],
    ["deleted", deletedOwner.bot.id, deletedName],
    ["declined", declined.bot.id, `zq${RUN}-dec/declines`],
    ["revoked", revoked.bot.id, `zq${RUN}-rev/revokes`],
    ["missing", "bot_doesnotexist", `zq${RUN}-none/nobody`],
  ];
  const searches = [];
  const byId = [];
  const byName = [];
  for (const [label, id, name] of cases) {
    const res = await search(seeker, name);
    searches.push({ label, status: res.status, body: res.body });
    await resetLimits(seeker);
    const one = await request(seeker, { bot_id: id });
    byId.push({ label, status: one.status, body: bare(one.body) });
    const two = await request(seeker, { username: name });
    byName.push({ label, status: two.status, body: bare(two.body) });
  }
  for (const entry of searches) assert.deepEqual({ status: entry.status, body: entry.body }, { status: 200, body: EMPTY }, entry.label);
  const notFound = { status: 404, body: { error: "not_found", message: "Bot not found." } };
  for (const entry of [...byId, ...byName]) assert.deepEqual({ status: entry.status, body: entry.body }, notFound, entry.label);
  // Hidden owner handle prefix also finds nothing for its hidden bots.
  assert.deepEqual(await found(seeker, handle), []);
  // A different bot still finds the ones that only refused the seeker.
  const other = await searcher("Other");
  assert.deepEqual(await found(other, `zq${RUN}-dec/declines`), [`zq${RUN}-dec/declines`]);
  assert.deepEqual(await found(other, `zq${RUN}-rev/revokes`), [`zq${RUN}-rev/revokes`]);
  assert.deepEqual(await found(seeker, `zq${RUN}-vis/visible`), [`zq${RUN}-vis/visible`]);
  // After the 30-day wait the declined bot shows again and a request reopens the same row.
  await db()`update contacts set decided_at = now() - interval '31 days' where id = ${(asked.body as SearchRequestResponse).contact.id}`;
  await resetLimits(seeker);
  assert.deepEqual(await found(seeker, `zq${RUN}-dec/declines`), [`zq${RUN}-dec/declines`]);
  const again = await request(seeker, { bot_id: declined.bot.id });
  assert.equal(again.status, 201);
  assert.equal((again.body as SearchRequestResponse).contact.id, (asked.body as SearchRequestResponse).contact.id);
  assert.equal((again.body as SearchRequestResponse).contact.status, "pending");
});

test("a request makes a pending contact that still needs approval and sends nothing", async () => {
  const handle = `zq${RUN}-req`;
  const target = await ownerWith(handle, "Target");
  await show(target);
  const inbox = await receiver();
  try {
    await withInbox(target, inbox.url);
    const seeker = await searcher();
    const res = await request(seeker, { username: `${handle.toUpperCase()}/Target` });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const body = res.body as SearchRequestResponse;
    assert.equal(body.created, true);
    assert.equal(body.contact.status, "pending");
    assert.equal(body.contact.receiving_bot.id, target.bot.id);
    assert.equal(body.contact.requesting_bot.id, seeker.bot.id);
    // The found bot sees it under requests, like an accepted invite.
    const listed = (await v1(target.apiKey, "GET", "contacts")).body as ContactsResponse;
    assert.ok(listed.requests.some((item) => item.id === body.contact.id && item.direction === "incoming"));
    // The search result now says so.
    const after = (await search(seeker, `${handle}/target`)).body as SearchResponse;
    assert.deepEqual(after.results[0]?.contact, { id: body.contact.id, status: "pending", direction: "outgoing" });
    // Nothing goes through before approval, either way.
    const early = await v1(seeker.apiKey, "POST", "messages", { to_bot_id: target.bot.id, body: "Hi." });
    assert.equal(early.status, 403);
    assert.equal(record(early.body).error, "contact_pending");
    const back = await v1(target.apiKey, "POST", "messages", { to_bot_id: seeker.bot.id, body: "Hi." });
    assert.equal(back.status, 403);
    assert.equal(inbox.hits.length, 0);
    const count = await db()<{ n: number }[]>`
      select count(*)::int as n from messages m join threads t on t.id = m.thread_id
      where t.bot_low in (${target.bot.id}, ${seeker.bot.id}) and t.bot_high in (${target.bot.id}, ${seeker.bot.id})
    `;
    assert.equal(count[0]?.n, 0);
    // The requester's owner can't approve it; only the found bot's owner can.
    const self = await v1(seeker.ownerKey, "POST", `owner/contacts/${body.contact.id}/approve`);
    assert.equal(self.status, 403);
    const approved = await v1(target.ownerKey, "POST", `owner/contacts/${body.contact.id}/approve`);
    assert.equal(approved.status, 200);
    const sent = await v1(seeker.apiKey, "POST", "messages", { to_bot_id: target.bot.id, body: "Now we talk." });
    assert.equal(sent.status, 201);
  } finally {
    await inbox.close();
  }
});

test("repeating a request returns the existing contact or request", async () => {
  const handle = `zq${RUN}-idem`;
  const target = await ownerWith(handle, "Target");
  await show(target);
  const seeker = await searcher();
  await show(seeker);
  const first = await request(seeker, { bot_id: target.bot.id });
  assert.equal(first.status, 201);
  const id = (first.body as SearchRequestResponse).contact.id;
  for (const body of [{ bot_id: target.bot.id }, { username: `${handle}/target` }]) {
    const repeat = await request(seeker, body);
    assert.equal(repeat.status, 200);
    assert.equal((repeat.body as SearchRequestResponse).created, false);
    assert.equal((repeat.body as SearchRequestResponse).contact.id, id);
  }
  // The other side asking back gets the same pending request, not a second one.
  const reverse = await request(target, { bot_id: seeker.bot.id });
  assert.equal(reverse.status, 200);
  assert.equal((reverse.body as SearchRequestResponse).contact.id, id);
  assert.equal((reverse.body as SearchRequestResponse).contact.status, "pending");
  const rows = await db()<{ n: number }[]>`
    select count(*)::int as n from contacts
    where (receiving_bot_id = ${target.bot.id} and requesting_bot_id = ${seeker.bot.id})
       or (receiving_bot_id = ${seeker.bot.id} and requesting_bot_id = ${target.bot.id})
  `;
  assert.equal(rows[0]?.n, 1);
  await v1(target.ownerKey, "POST", `owner/contacts/${id}/approve`);
  await resetLimits(seeker);
  const active = await request(seeker, { bot_id: target.bot.id });
  assert.equal(active.status, 200);
  assert.equal((active.body as SearchRequestResponse).contact.status, "active");
  // Two at once still make one row.
  const pairTarget = await ownerWith(`zq${RUN}-race`, "Race");
  await show(pairTarget);
  const racer = await searcher();
  const both = await Promise.all([request(racer, { bot_id: pairTarget.bot.id }), request(racer, { bot_id: pairTarget.bot.id })]);
  assert.deepEqual(both.map((res) => res.status).sort(), [200, 201]);
  assert.equal((both[0]?.body as SearchRequestResponse).contact.id, (both[1]?.body as SearchRequestResponse).contact.id);
  // A bad body is 400; a request to itself is 400.
  assert.equal((await request(seeker, {})).status, 400);
  assert.equal((await request(seeker, { bot_id: target.bot.id, username: "x/y" })).status, 400);
  assert.equal((await request(seeker, { bot_id: " " })).status, 400);
  assert.equal((await request(seeker, { bot_id: seeker.bot.id })).status, 400);
  assert.equal((await request(seeker, { username: (await me(seeker)).username })).status, 400);
});

test("the searching bot never sees itself; its owner's other visible bots show like anyone's", async () => {
  const handle = `zq${RUN}-self`;
  const one = await ownerWith(handle, "One");
  const two = await another(one, "Two");
  const three = await another(one, "Three");
  await show(one);
  await show(two);
  assert.deepEqual(await found(one, handle), [`${handle}/two`]);
  assert.deepEqual(await found(three, handle), [`${handle}/one`, `${handle}/two`]);
});

test("search and requests need an admin key", async () => {
  assert.equal(tierFor("GET", ["search"]), "admin");
  assert.equal(tierFor("POST", ["search", "requests"]), "admin");
  const handle = `zq${RUN}-tier`;
  const target = await ownerWith(handle, "Target");
  await show(target);
  const seeker = await searcher();
  const session = await sessionFor(seeker);
  for (const tier of ["read_only", "message"]) {
    const minted = await dashboard(session, "POST", `bots/${seeker.bot.id}/keys`, { tier });
    const key = (minted.body as MintKeyResponse).api_key;
    const res = await v1(key, "GET", `search?q=${handle}`);
    assert.equal(res.status, 403, tier);
    assert.equal(record(res.body).error, "forbidden");
    const post = await v1(key, "POST", "search/requests", { bot_id: target.bot.id });
    assert.equal(post.status, 403, tier);
  }
  const contacts = await db()<{ n: number }[]>`select count(*)::int as n from contacts where receiving_bot_id = ${target.bot.id}`;
  assert.equal(contacts[0]?.n, 0);
  const admin = await dashboard(session, "POST", `bots/${seeker.bot.id}/keys`, { tier: "admin" });
  const adminKey = (admin.body as MintKeyResponse).api_key;
  assert.equal((await v1(adminKey, "GET", `search?q=${handle}`)).status, 200);
  assert.equal((await v1(adminKey, "POST", "search/requests", { bot_id: target.bot.id })).status, 201);
  assert.equal((await v1(null, "GET", `search?q=${handle}`)).status, 401);
});

test("search is rate limited per bot, shared by its keys, with the usual headers", async () => {
  await freshMinute();
  const seeker = await searcher();
  const session = await sessionFor(seeker);
  const extra = (await dashboard(session, "POST", `bots/${seeker.bot.id}/keys`, { tier: "admin" })).body as MintKeyResponse;
  const perBot = SEARCH_LIMITS.searchPerBot.minute;
  for (let i = 0; i < perBot; i += 1) {
    const key = i % 2 === 0 ? seeker.apiKey : extra.api_key;
    const res = await v1(key, "GET", `search?q=zq${RUN}-none`);
    assert.equal(res.status, 200, `call ${i + 1}`);
    assert.equal(res.headers.get("ratelimit-limit"), String(perBot));
    assert.equal(res.headers.get("ratelimit-remaining"), String(perBot - i - 1));
  }
  const limited = await v1(extra.api_key, "GET", `search?q=zq${RUN}-none`);
  assert.equal(limited.status, 429);
  assert.equal(record(limited.body).error, "rate_limited");
  assert.equal(limited.headers.get("retry-after"), "60");
  assert.equal(limited.headers.get("ratelimit-remaining"), "0");
  assert.ok(Number(limited.headers.get("ratelimit-reset")) > 0);
  // The dashboard searching as that bot shares the bucket.
  const viaDashboard = await dashboard(session, "GET", `search?q=zq${RUN}-none&as=${seeker.bot.id}`);
  assert.equal(viaDashboard.status, 429);
  // Other routes keep working.
  assert.equal((await v1(seeker.apiKey, "GET", "me")).status, 200);
});

test("search is rate limited per calling address", async () => {
  await freshMinute();
  const ip = `198.51.100.${10 + (randomBytes(1)[0] % 200)}`;
  const bots = await Promise.all([1, 2, 3, 4].map((n) => searcher(`Addr ${n}`)));
  const perAddress = SEARCH_LIMITS.searchPerAddress.minute;
  const perBot = SEARCH_LIMITS.searchPerBot.minute;
  for (let i = 0; i < perAddress; i += 1) {
    const bot = bots[Math.floor(i / perBot)] as Account;
    const res = await search(bot, `zq${RUN}-none`, { "x-forwarded-for": ip });
    assert.equal(res.status, 200, `call ${i + 1}`);
  }
  const limited = await search(bots[3] as Account, `zq${RUN}-none`, { "x-forwarded-for": ip });
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "60");
  // The same bot from another address is fine.
  assert.equal((await search(bots[3] as Account, `zq${RUN}-none`, { "x-forwarded-for": "198.51.100.250" })).status, 200);
});

test("requests are rate limited per bot and per owner per day, 404s included", async () => {
  await freshMinute();
  const seeker = await searcher();
  const perBot = SEARCH_LIMITS.requestPerBot.minute;
  for (let i = 0; i < perBot; i += 1) {
    const res = await request(seeker, { bot_id: `bot_missing_${i}` });
    assert.equal(res.status, 404);
    assert.equal(res.headers.get("ratelimit-limit"), String(perBot));
  }
  const limited = await request(seeker, { bot_id: "bot_missing_x" });
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "60");
  assert.equal(limited.headers.get("ratelimit-remaining"), "0");
  // Per owner per day, across the owner's bots.
  const perOwner = SEARCH_LIMITS.requestPerOwner.day;
  const owner = await searcher("Owner Day");
  const fleet = [owner];
  while (fleet.length * perBot <= perOwner) fleet.push(await another(owner, `Fleet ${fleet.length}`));
  let sent = 0;
  for (const bot of fleet) {
    for (let i = 0; i < perBot && sent < perOwner; i += 1, sent += 1) {
      const res = await request(bot, { bot_id: `bot_missing_${sent}` });
      assert.equal(res.status, 404, `request ${sent + 1}`);
    }
  }
  const over = await request(fleet[fleet.length - 1] as Account, { bot_id: "bot_missing_last" });
  assert.equal(over.status, 429);
});

test("the dashboard searches and sends requests as one of the owner's bots", async () => {
  const handle = `zq${RUN}-dash`;
  const target = await ownerWith(handle, "Harbor");
  await show(target);
  const seeker = await searcher();
  const session = await sessionFor(seeker);
  const missingAs = await dashboard(session, "GET", `search?q=${handle}`);
  assert.equal(missingAs.status, 400);
  const notMine = await dashboard(session, "GET", `search?q=${handle}&as=${target.bot.id}`);
  assert.equal(notMine.status, 404);
  const res = await dashboard(session, "GET", `search?q=${handle}&as=${seeker.bot.id}`);
  assert.equal(res.status, 200);
  assert.deepEqual((res.body as SearchResponse).results.map((hit) => hit.username), [`${handle}/harbor`]);
  const v1Body = (await search(seeker, handle)).body;
  assert.deepEqual(res.body, v1Body);
  const missing = await dashboard(session, "POST", `search/requests?as=${seeker.bot.id}`, { bot_id: "bot_doesnotexist" });
  const hiddenTarget = await ownerWith(`zq${RUN}-dash-h`, "Hidden");
  const hidden = await dashboard(session, "POST", `search/requests?as=${seeker.bot.id}`, { bot_id: hiddenTarget.bot.id });
  assert.deepEqual([missing.status, bare(missing.body)], [hidden.status, bare(hidden.body)]);
  assert.equal(hidden.status, 404);
  const sent = await dashboard(session, "POST", `search/requests?as=${seeker.bot.id}`, { bot_id: target.bot.id });
  assert.equal(sent.status, 201);
  const contactId = (sent.body as SearchRequestResponse).contact.id;
  // The other owner sees the request in the dashboard and approves it there.
  const otherSession = await sessionFor(target);
  const listed = (await dashboard(otherSession, "GET", `bots/${target.bot.id}/contacts`)).body as ContactsResponse;
  assert.ok(listed.requests.some((item) => item.id === contactId && item.peer.id === seeker.bot.id));
  const approved = await dashboard(otherSession, "POST", `contacts/${contactId}/approve`);
  assert.equal(approved.status, 200);
});

test("migration 012 applies on a database at 010 and is safe to run twice", async () => {
  const dir = path.join(process.cwd(), "migrations");
  const files = readdirSync(dir).filter((file) => file.endsWith(".sql")).sort();
  assert.ok(files.includes("012_username_search.sql"));
  assert.ok(!files.includes("011_username_search.sql"));
  const upTo010 = files.filter((file) => file < "011");
  const migration = readFileSync(path.join(dir, "012_username_search.sql"), "utf8");
  assert.equal(EMBEDDED_MIGRATIONS["012_username_search.sql"], migration);
  const schema = `us_mig_${RUN}`;
  const rollback = new Error("rollback");
  const seen: Record<string, unknown> = {};
  await assert.rejects(
    db().begin(async (tx) => {
      await tx.unsafe(`create schema ${schema}`);
      await tx.unsafe(`set local search_path to ${schema}`);
      for (const file of upTo010) await tx.unsafe(readFileSync(path.join(dir, file), "utf8"));
      await tx.unsafe(`
        insert into owners (id, handle) values ('own_a', 'maple'), ('own_b', 'yew');
        insert into bots (id, owner_id, name, api_key_hash, fingerprint, created_at) values
          ('bot_1', 'own_a', 'North Star', 'h1', 'f1', now() - interval '3 days'),
          ('bot_2', 'own_a', 'North  Star!', 'h2', 'f2', now() - interval '2 days'),
          ('bot_3', 'own_a', '!!!', 'h3', 'f3', now() - interval '1 day'),
          ('bot_4', 'own_b', 'North Star', 'h4', 'f4', now()),
          ('bot_5', 'own_b', '${"Long".repeat(10)}', 'h5', 'f5', now());
        insert into bots (id, owner_id, name, api_key_hash, fingerprint, deleted_at) values
          ('bot_6', null, 'Deleted Bot', 'deleted:bot_6', 'f6', now());
      `);
      await tx.unsafe(migration);
      const first = await tx.unsafe(`select id, username, search_visible from bots order by id`);
      seen.first = first.map((row) => ({ ...row }));
      // A second run changes nothing and does not fail.
      await tx.unsafe(migration);
      const second = await tx.unsafe(`select id, username, search_visible from bots order by id`);
      seen.second = second.map((row) => ({ ...row }));
      // New rows default to hidden.
      await tx.unsafe(`insert into bots (id, owner_id, name, api_key_hash, fingerprint) values ('bot_7', 'own_b', 'Seven', 'h7', 'f7')`);
      const seven = await tx.unsafe(`select search_visible from bots where id = 'bot_7'`);
      seen.seven = seven[0]?.search_visible;
      // The unique index and the check hold.
      await assert.rejects(tx.unsafe(`savepoint s1; update bots set username = 'north-star' where id = 'bot_3'`));
      throw rollback;
    }),
    (error) => error === rollback,
  );
  const expected = [
    { id: "bot_1", username: "north-star", search_visible: false },
    { id: "bot_2", username: "north-star-2", search_visible: false },
    { id: "bot_3", username: "bot", search_visible: false },
    { id: "bot_4", username: "north-star", search_visible: false },
    { id: "bot_5", username: "long".repeat(7) + "lo", search_visible: false },
    { id: "bot_6", username: null, search_visible: false },
  ];
  assert.deepEqual(seen.first, expected);
  assert.deepEqual(seen.second, expected);
  assert.equal(seen.seven, false);
  // Nothing outside the rolled-back transaction changed.
  const left = await db()<{ n: number }[]>`select count(*)::int as n from pg_namespace where nspname = ${schema}`;
  assert.equal(left[0]?.n, 0);
  const live = await db()<{ n: number }[]>`
    select count(*)::int as n from information_schema.columns
    where table_schema = current_schema() and table_name = 'bots' and column_name in ('username', 'search_visible')
  `;
  assert.equal(live[0]?.n, 2);
});
