/**
 * Backchannel default bot marks: pick a shape and colour for a bot.
 *
 * Ported from Design's assign.js.
 * - A stored avatar_shape / avatar_color from the bot's Grok Bot profile wins
 *   (case-insensitive). Each field falls back on its own.
 * - Otherwise the value comes from a stable 32-bit FNV-1a hash of the bot id,
 *   never the name, so a bot always gets the same mark. Shape and colour use
 *   separately salted hashes: 7 shapes x 9 colours = 63 marks.
 */

export const MARK_SHAPES = ["blob", "cloud", "shield", "wedge", "squircle", "hex", "tablet"] as const;
export const MARK_COLORS = ["red", "orange", "yellow", "green", "teal", "cyan", "violet", "brown", "black"] as const;

export type MarkShape = (typeof MARK_SHAPES)[number];
export type MarkColor = (typeof MARK_COLORS)[number];

/** Optical size so each shape's visual weight matches the blob. */
export const MARK_SCALE: Record<MarkShape, number> = {
  blob: 1,
  cloud: 1,
  shield: 1,
  wedge: 1.15,
  squircle: 1,
  hex: 1,
  tablet: 0.95,
};

export function fnv1a32(str: string): number {
  let h = 0x811c9dc5;
  for (const b of new TextEncoder().encode(str)) {
    h ^= b;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

// Extra avalanche (murmur3 finalizer) so neighbouring ids spread across buckets.
function mix(input: number): number {
  let h = input;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

function pick<T>(list: readonly T[], id: string, salt: string): T {
  return list[mix(fnv1a32(salt + ":" + id)) % list.length] as T;
}

const norm = (v: unknown) => (typeof v === "string" ? v.trim().toLowerCase() : "");

export function isMarkShape(v: unknown): v is MarkShape {
  return (MARK_SHAPES as readonly string[]).includes(norm(v));
}

export function isMarkColor(v: unknown): v is MarkColor {
  return (MARK_COLORS as readonly string[]).includes(norm(v));
}

export type MarkInput = {
  id: string;
  avatar_shape?: string | null;
  avatar_color?: string | null;
};

export function assignMark(bot: MarkInput): {
  shape: MarkShape;
  color: MarkColor;
  shapeSource: "stored" | "hash";
  colorSource: "stored" | "hash";
} {
  const s = norm(bot.avatar_shape);
  const c = norm(bot.avatar_color);
  const shapeStored = (MARK_SHAPES as readonly string[]).includes(s);
  const colorStored = (MARK_COLORS as readonly string[]).includes(c);
  // A bot with no id yet (the placeholder owner before sign-in loads) hashes the empty id.
  const id = bot.id ?? "";
  return {
    shape: shapeStored ? (s as MarkShape) : pick(MARK_SHAPES, id, "botline-shape"),
    color: colorStored ? (c as MarkColor) : pick(MARK_COLORS, id, "botline-color"),
    shapeSource: shapeStored ? "stored" : "hash",
    colorSource: colorStored ? "stored" : "hash",
  };
}

/** Which picture an avatar slot shows: an uploaded picture wins over the mark. */
export function avatarKind(bot: { has_avatar: boolean; dashboard_avatar_path?: string; avatar_path?: string }): "picture" | "mark" {
  const raw = bot.has_avatar ? bot.dashboard_avatar_path || bot.avatar_path : "";
  return raw ? "picture" : "mark";
}
