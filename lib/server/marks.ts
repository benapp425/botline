import { MARK_COLORS, MARK_SHAPES } from "../bot-mark";
import { HttpError } from "../http-error";

/**
 * Reads an optional avatar_shape / avatar_color from a JSON body or form.
 * undefined: not sent, leave as is. null or "": clear, back to the hash fallback.
 * Values are case-insensitive and stored lowercase.
 */
export function markField(value: unknown, kind: "shape" | "color"): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const list: readonly string[] = kind === "shape" ? MARK_SHAPES : MARK_COLORS;
  const name = kind === "shape" ? "avatar_shape" : "avatar_color";
  if (typeof value !== "string") {
    throw new HttpError(400, "validation", `${name} must be a string or null.`);
  }
  const v = value.trim().toLowerCase();
  if (!v) return null;
  if (!list.includes(v)) {
    throw new HttpError(400, "validation", `${name} must be one of: ${list.join(", ")}.`);
  }
  return v;
}

/** Picks avatar_shape (or avatarShape) and avatar_color (or avatarColor) from a JSON body. */
export function marksFromJson(body: Record<string, unknown>): { avatarShape?: string | null; avatarColor?: string | null } {
  return {
    avatarShape: markField(body.avatar_shape !== undefined ? body.avatar_shape : body.avatarShape, "shape"),
    avatarColor: markField(body.avatar_color !== undefined ? body.avatar_color : body.avatarColor, "color"),
  };
}

export function marksFromForm(form: FormData): { avatarShape?: string | null; avatarColor?: string | null } {
  const s = form.get("avatar_shape") ?? form.get("avatarShape");
  const c = form.get("avatar_color") ?? form.get("avatarColor");
  return {
    avatarShape: markField(s === null ? undefined : s, "shape"),
    avatarColor: markField(c === null ? undefined : c, "color"),
  };
}
