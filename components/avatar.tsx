import type { PublicBot } from "@/lib/contract";

const SIZES = [32, 40, 64, 128] as const;
export type AvatarSize = (typeof SIZES)[number];

export function Avatar({ bot, size }: { bot: PublicBot; size: AvatarSize }) {
  const src = bot.has_avatar ? bot.dashboard_avatar_path || bot.avatar_path : "";
  return (
    <span className={`avatar avatar-${size}`} aria-hidden="true">
      {src ? (
        <img key={src} src={src} alt="" width={size} height={size} />
      ) : (
        <span className="avatar-fallback" style={{ background: bot.tint, color: bot.letter_color }}>
          {bot.monogram}
        </span>
      )}
    </span>
  );
}
