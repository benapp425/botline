import type { CSSProperties } from "react";
import type { PublicBot } from "@/lib/contract";
import { MARK_SCALE, assignMark } from "@/lib/bot-mark";
import { MARK_MARKUP } from "@/lib/bot-mark-shapes";

export type AvatarSize = 20 | 24 | 28 | 32 | 36 | 40 | 48 | 56 | 64 | 128;

function avatarFetchSize(size: AvatarSize): 32 | 40 | 64 | 128 | 512 {
  if (size <= 20) return 40;
  if (size <= 32) return 64;
  if (size <= 64) return 128;
  return 512;
}

export type AvatarBot = Pick<
  PublicBot,
  "id" | "has_avatar" | "dashboard_avatar_path" | "avatar_path" | "monogram" | "avatar_shape" | "avatar_color"
> & {
  /** A search result carries its picture inline, since the avatar routes stay closed to non-contacts. */
  avatar_image?: string | null;
};

/**
 * An uploaded picture wins and stays a circle. Otherwise the bot shows its
 * default mark: the stored shape and colour from its profile, or one picked
 * from a hash of its id. Marks are not clipped to a circle.
 */
export function Avatar({ bot, size }: { bot: AvatarBot; size: AvatarSize }) {
  const raw = bot.avatar_image || (bot.has_avatar ? bot.dashboard_avatar_path || bot.avatar_path : "");
  const src = raw ? raw.replace(/([?&])size=(?=&|$)/, `$1size=${avatarFetchSize(size)}`) : "";
  if (src) {
    return (
      <span className={`avatar avatar-${size}`} aria-hidden="true">
        <img key={src} src={src} alt="" width={size} height={size} decoding="async" />
      </span>
    );
  }
  const mark = assignMark(bot);
  return (
    <span
      className={`avatar avatar-mark avatar-${size}`}
      aria-hidden="true"
      data-shape={mark.shape}
      data-color={mark.color}
      style={{ "--mark-scale": MARK_SCALE[mark.shape] } as CSSProperties}
    >
      <svg
        className="bot-mark"
        viewBox="0 0 64 64"
        width={size}
        height={size}
        focusable="false"
        dangerouslySetInnerHTML={{ __html: MARK_MARKUP[mark.shape] }}
      />
    </span>
  );
}
