import assert from "node:assert/strict";
import test from "node:test";
import type { SearchResult } from "../lib/contract";
import {
  EMPTY_USERNAME_SEARCH,
  focusKeyOf,
  motionDelay,
  resolveAs,
  searchKey,
  sentKey,
  usernameQueryState,
  usernameSearchReducer as reduce,
  type UsernameSearch,
  type UsernameSearchAction,
} from "../ui/data/username-search";

const hit = (id: string, name = id): SearchResult => ({
  id,
  name,
  title: null,
  owner_handle: "owner",
  username: `owner/${name.toLowerCase()}`,
  fingerprint: "fp",
  monogram: name.slice(0, 1),
  tint: "#245e52",
  letter_color: "#ffffff",
  has_avatar: false,
  avatar_path: "",
  dashboard_avatar_path: "",
  avatar_image: null,
  avatar_shape: null,
  avatar_color: null,
  contact: null,
});

const run = (...actions: UsernameSearchAction[]): UsernameSearch => actions.reduce(reduce, EMPTY_USERNAME_SEARCH);

test("a short query waits for Return; three characters search as you type", () => {
  assert.equal(usernameQueryState("", false), "empty");
  assert.equal(usernameQueryState("  ", false), "empty");
  assert.equal(usernameQueryState("ab", false), "short");
  assert.equal(usernameQueryState("ab", true), "ready");
  assert.equal(usernameQueryState("abc", false), "ready");
});

test("typing keeps results while the query stays long enough, and drops them below it", () => {
  const found = run({ type: "type", query: "light" }, { type: "found", key: searchKey("bot_a", "light"), hits: [hit("bot_l")], at: 10 });
  const longer = reduce(found, { type: "type", query: "lighth" });
  assert.equal(longer.results, found.results, "a longer query shows the last results until new ones land");
  assert.equal(longer.submitted, null);
  const short = reduce(longer, { type: "type", query: "li" });
  assert.equal(short.results, null);
  assert.equal(short.failed, null);
  const cleared = reduce(found, { type: "type", query: "" });
  assert.equal(cleared.results, null);
  assert.equal(reduce(found, { type: "type", query: "light" }), found, "the same query changes nothing");
});

test("Return marks the query it was pressed on; typing again clears it", () => {
  const submitted = run({ type: "type", query: "ab" }, { type: "submit" });
  assert.equal(submitted.submitted, "ab");
  assert.equal(reduce(submitted, { type: "submit" }), submitted);
  assert.equal(reduce(submitted, { type: "type", query: "abc" }).submitted, null);
});

test("rows already shown keep the time they first appeared, so they don't rise again", () => {
  const first = run({ type: "type", query: "light" }, { type: "found", key: "k1", hits: [hit("bot_a"), hit("bot_b")], at: 100 });
  assert.deepEqual(first.results?.shownAt, { bot_a: 100, bot_b: 100 });
  const again = reduce(first, { type: "found", key: "k2", hits: [hit("bot_b"), hit("bot_c")], at: 900 });
  assert.deepEqual(again.results?.shownAt, { bot_b: 100, bot_c: 900 }, "bot_b stays as it was; only bot_c is new");
  assert.equal(again.results?.key, "k2");
  const fresh = reduce(reduce(again, { type: "type", query: "" }), { type: "type", query: "light" });
  const after = reduce(fresh, { type: "found", key: "k1", hits: [hit("bot_b")], at: 2000 });
  assert.deepEqual(after.results?.shownAt, { bot_b: 2000 }, "after the results were cleared, a row is new again");
});

test("a failure shows until results land", () => {
  const failed = run({ type: "type", query: "light" }, { type: "failed", message: "Network error." });
  assert.equal(failed.failed, "Network error.");
  assert.equal(reduce(failed, { type: "found", key: "k", hits: [], at: 1 }).failed, null);
});

test("sending, sent and a failed send are per sending bot", () => {
  const sending = run({ type: "sending", as: "bot_me", botId: "bot_l", at: 5 });
  assert.deepEqual(sending.sent[sentKey("bot_me", "bot_l")], { state: "sending", at: 5 });
  const sent = reduce(sending, { type: "sent", as: "bot_me", botId: "bot_l", at: 8 });
  assert.deepEqual(sent.sent[sentKey("bot_me", "bot_l")], { state: "sent", at: 8 });
  assert.equal(sent.sent[sentKey("bot_other", "bot_l")], undefined, "another of the owner's bots has not asked");

  const failed = reduce(sending, { type: "send-failed", as: "bot_me", botId: "bot_l", message: "Too many requests." });
  assert.equal(failed.sent[sentKey("bot_me", "bot_l")], undefined);
  assert.deepEqual(failed.rowError, { key: sentKey("bot_me", "bot_l"), message: "Too many requests." });
  assert.equal(reduce(failed, { type: "sending", as: "bot_me", botId: "bot_l", at: 9 }).rowError, null, "trying again clears the error");
  assert.equal(reduce(failed, { type: "choose", as: "bot_other" }).rowError, null, "picking another bot clears it too");
});

test("Send As falls back to the first bot when the pick is gone", () => {
  assert.equal(resolveAs(["bot_a", "bot_b"], "bot_b", "bot_x"), "bot_b");
  assert.equal(resolveAs(["bot_a", "bot_b"], "bot_gone", "bot_x"), "bot_a");
  assert.equal(resolveAs(["bot_a"], null, "bot_x"), "bot_a");
  assert.equal(resolveAs([], null, "bot_x"), "bot_x");
});

test("the search key is the bot and the normalized query, cut to the server's limit", () => {
  assert.equal(searchKey("bot_a", "  @Owner/Light "), searchKey("bot_a", "owner/light"));
  assert.notEqual(searchKey("bot_a", "owner/light"), searchKey("bot_b", "owner/light"));
  assert.equal(searchKey("bot_a", "x".repeat(500)), searchKey("bot_a", "x".repeat(400)));
});

test("an entrance animation is put where it would be by now", () => {
  assert.equal(motionDelay(undefined, 100), undefined);
  assert.equal(motionDelay(100, 100), undefined, "just in: plays from the start");
  assert.equal(motionDelay(100, 99), undefined);
  assert.equal(motionDelay(100, 1600.4), "-1500ms", "shown again later: already at its end");
});

test("focus keys name the username field and Send Request buttons only", () => {
  const el = (selector: string | null, data: Record<string, string> = {}) => ({
    matches: (query: string) => query === selector,
    dataset: data as DOMStringMap,
  });
  assert.equal(focusKeyOf(el("[data-search=\"username\"]")), "field");
  assert.equal(focusKeyOf(el(null, { searchFocus: "send:bot_l" })), "send:bot_l");
  assert.equal(focusKeyOf(el(null)), null);
});
