import type { PublicBot } from "@/lib/contract";

export type AvatarSize = 20 | 24 | 32 | 40 | 64 | 128;

/** Eight muted hues. Light letter keeps AA contrast on every swatch in both themes. */
const MARKS = [
  { background: "#245E52", color: "#F7F5F0" },
  { background: "#1E4E72", color: "#F7F5F0" },
  { background: "#6E3E56", color: "#F7F5F0" },
  { background: "#6A4524", color: "#F7F5F0" },
  { background: "#3E5228", color: "#F7F5F0" },
  { background: "#4A3E68", color: "#F7F5F0" },
  { background: "#2E445C", color: "#F7F5F0" },
  { background: "#6A3830", color: "#F7F5F0" },
] as const;

function markFor(botId: string) {
  let hash = 5381;
  for (let i = 0; i < botId.length; i += 1) {
    hash = (Math.imul(hash, 33) ^ botId.charCodeAt(i)) >>> 0;
  }
  return MARKS[hash % MARKS.length];
}

function avatarFetchSize(size: AvatarSize): 32 | 40 | 64 | 128 | 512 {
  if (size <= 20) return 40;
  if (size <= 32) return 64;
  if (size <= 64) return 128;
  return 512;
}

/** Avatars cross-fade when the picture changes: the new image is keyed and fades in over the old tint. */
export function Avatar({ bot, size }: { bot: Pick<PublicBot, "id" | "has_avatar" | "dashboard_avatar_path" | "avatar_path" | "monogram">; size: AvatarSize }) {
  const raw = bot.has_avatar ? bot.dashboard_avatar_path || bot.avatar_path : "";
  const src = raw ? raw.replace(/([?&])size=(?=&|$)/, `$1size=${avatarFetchSize(size)}`) : "";
  const mark = markFor(bot.id);
  return (
    <span className={`avatar avatar-${size}`} aria-hidden="true" style={{ background: mark.background }}>
      {src ? (
        <img key={src} src={src} alt="" width={size} height={size} decoding="async" />
      ) : (
        <span key={`mono-${bot.monogram}`} className="avatar-fallback" style={{ background: mark.background, color: mark.color }}>
          {bot.monogram}
        </span>
      )}
    </span>
  );
}
