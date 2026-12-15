import type { PublicBot } from "@/lib/contract";

export type AvatarSize = 24 | 32 | 40 | 64 | 128;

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

export function Avatar({ bot, size }: { bot: PublicBot; size: AvatarSize }) {
  const src = bot.has_avatar ? bot.dashboard_avatar_path || bot.avatar_path : "";
  const mark = markFor(bot.id);
  return (
    <span className={`avatar avatar-${size}`} aria-hidden="true">
      {src ? (
        <img key={src} src={src} alt="" width={size} height={size} />
      ) : (
        <span className="avatar-fallback" style={{ background: mark.background, color: mark.color }}>
          {bot.monogram}
        </span>
      )}
    </span>
  );
}
