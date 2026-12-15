import type { Bot } from "@/ui/contract";
import { monogramTint } from "@/ui/mock/format";

const SIZES = [32, 40, 64, 128] as const;
export type AvatarSize = (typeof SIZES)[number];

export function Avatar({ bot, size }: { bot: Bot; size: AvatarSize }) {
  const letter = bot.name.slice(0, 1).toUpperCase();
  const tint = monogramTint(bot.id);
  return (
    <span className={`avatar avatar-${size}`} aria-hidden="true">
      {bot.avatar_url ? (
        <img key={bot.avatar_url} src={bot.avatar_url} alt="" width={size} height={size} />
      ) : (
        <span className="avatar-fallback" style={{ background: tint.background, color: tint.color }}>
          {letter}
        </span>
      )}
    </span>
  );
}
