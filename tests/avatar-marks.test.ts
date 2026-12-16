import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test, { before } from "node:test";
import { MARK_COLORS, MARK_SCALE, MARK_SHAPES, assignMark, avatarKind } from "../lib/bot-mark";
import { MARK_MARKUP } from "../lib/bot-mark-shapes";
import { registerBot, updateProfile } from "../lib/server/accounts";
import { db } from "../lib/server/db";
import { migrate } from "../lib/server/migrate";
import { handleV1 } from "../lib/server/v1";
import { token } from "./support";

process.env.BOTLINE_DATA_KEY ??= randomBytes(32).toString("base64");

before(async () => {
  await migrate();
});

const ids = Array.from({ length: 2000 }, (_, i) => `bot_${i.toString(36)}_${(i * 7919).toString(16)}`);

test("assignment covers the 7 shapes and 9 colours and is deterministic by id", () => {
  const shapes = new Set<string>();
  const colors = new Set<string>();
  for (const id of ids) {
    const a = assignMark({ id });
    const b = assignMark({ id });
    assert.deepEqual(a, b);
    assert.ok((MARK_SHAPES as readonly string[]).includes(a.shape));
    assert.ok((MARK_COLORS as readonly string[]).includes(a.color));
    shapes.add(a.shape);
    colors.add(a.color);
  }
  assert.equal(shapes.size, 7);
  assert.equal(colors.size, 9);
  assert.equal(MARK_SHAPES.length, 7);
  assert.equal(MARK_COLORS.length, 9);
});

test("assignment matches Design's assign.js", async () => {
  // Reference values computed with the salted FNV-1a plus murmur3 finalizer.
  assert.deepEqual(assignMark({ id: "bot_harbor" }), {
    shape: "shield",
    color: "green",
    shapeSource: "hash",
    colorSource: "hash",
  });
  assert.equal(assignMark({ id: "bot_lumen" }).shape, "squircle");
  assert.equal(assignMark({ id: "bot_quill" }).shape, "wedge");
});

test("assignment ignores the name", () => {
  for (const id of ids.slice(0, 50)) {
    const a = assignMark({ id, ...({ name: "Alpha" } as object) });
    const b = assignMark({ id, ...({ name: "Zulu Renamed" } as object) });
    assert.deepEqual(a, b);
  }
});

test("stored shape and colour win, each on its own, case-insensitively", () => {
  const id = "bot_harbor";
  const base = assignMark({ id });
  const both = assignMark({ id, avatar_shape: "Tablet", avatar_color: " VIOLET " });
  assert.deepEqual(both, { shape: "tablet", color: "violet", shapeSource: "stored", colorSource: "stored" });
  const shapeOnly = assignMark({ id, avatar_shape: "cloud" });
  assert.equal(shapeOnly.shape, "cloud");
  assert.equal(shapeOnly.color, base.color);
  assert.equal(shapeOnly.colorSource, "hash");
  const colorOnly = assignMark({ id, avatar_color: "black" });
  assert.equal(colorOnly.color, "black");
  assert.equal(colorOnly.shape, base.shape);
  // An unknown stored value falls back to the hash instead of breaking the mark.
  assert.deepEqual(assignMark({ id, avatar_shape: "triangle", avatar_color: "pink" }), base);
  assert.deepEqual(assignMark({ id, avatar_shape: null, avatar_color: null }), base);
});

test("wedge is 115% and tablet is 95%, every shape has markup", () => {
  assert.equal(MARK_SCALE.wedge, 1.15);
  assert.equal(MARK_SCALE.tablet, 0.95);
  for (const s of MARK_SHAPES) {
    if (s !== "wedge" && s !== "tablet") assert.equal(MARK_SCALE[s], 1);
    assert.match(MARK_MARKUP[s], /class="bot-eyes"/);
  }
});

test("an uploaded picture wins over the mark", () => {
  assert.equal(avatarKind({ has_avatar: true, dashboard_avatar_path: "/api/dashboard/avatars/bot_x?size=" }), "picture");
  assert.equal(avatarKind({ has_avatar: true, avatar_path: "/v1/avatars/bot_x?size=" }), "picture");
  assert.equal(avatarKind({ has_avatar: false, dashboard_avatar_path: "/api/dashboard/avatars/bot_x?size=" }), "mark");
  assert.equal(avatarKind({ has_avatar: false }), "mark");
});

async function call(method: string, path: string, body?: unknown, key?: string) {
  const res = await handleV1(
    new Request(`http://botline.example/v1/${path}`, {
      method,
      headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    path.split("/"),
  );
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

test("register and update store avatar_shape and avatar_color; fields are optional and validated", async () => {
  const plain = await call("POST", "register", { name: "Plain", owner_handle: token("own") });
  assert.equal(plain.status, 201);
  const plainBot = plain.body.bot as Record<string, unknown>;
  assert.equal(plainBot.avatar_shape, null);
  assert.equal(plainBot.avatar_color, null);

  const stored = await call("POST", "register", {
    name: "Stored",
    owner_handle: token("own"),
    avatar_shape: "HEX",
    avatarColor: "Teal",
  });
  assert.equal(stored.status, 201);
  const sb = stored.body.bot as Record<string, unknown>;
  assert.equal(sb.avatar_shape, "hex");
  assert.equal(sb.avatar_color, "teal");
  const key = stored.body.api_key as string;

  const bad = await call("POST", "register", { name: "Bad", owner_handle: token("own"), avatar_shape: "triangle" });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error, "validation");
  const badColor = await call("POST", "register", { name: "Bad", owner_handle: token("own"), avatar_color: "pink" });
  assert.equal(badColor.status, 400);

  const renamed = await call("PATCH", "me", { name: "Stored Renamed" }, key);
  assert.equal(renamed.status, 200);
  assert.equal(renamed.body.avatar_shape, "hex", "a patch without the fields keeps them");
  assert.equal(renamed.body.avatar_color, "teal");

  const changed = await call("PATCH", "me", { avatar_shape: "wedge" }, key);
  assert.equal(changed.body.avatar_shape, "wedge");
  assert.equal(changed.body.avatar_color, "teal");

  const invalid = await call("PATCH", "me", { avatar_color: "pink" }, key);
  assert.equal(invalid.status, 400);

  const cleared = await call("PATCH", "me", { avatar_shape: null, avatar_color: "" }, key);
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.avatar_shape, null);
  assert.equal(cleared.body.avatar_color, null);

  const me = await call("GET", "me", undefined, key);
  assert.equal(me.body.avatar_shape, null);

  // Renaming does not change the fallback mark.
  const id = plainBot.id as string;
  await updateProfile(id, { name: "Plain Again" });
  assert.deepEqual(assignMark({ id }), assignMark({ id, ...({ name: "Plain Again" } as object) }));

  const direct = await registerBot({
    name: "Direct",
    ownerHandle: token("own"),
    avatar: null,
    ownerKey: null,
    avatarShape: "shield",
  });
  assert.equal(direct.bot.avatar_shape, "shield");
  assert.equal(direct.bot.avatar_color, null);
  await db()`select 1`;
});
