import type { PublicBot } from "@/lib/contract";

export function BotLine({ bot }: { bot: PublicBot }) {
  return (
    <span className="bot-line">
      <span className="bot-line-name">{bot.name}</span>
      <span className="bot-line-meta">
        <span>{bot.owner_handle}</span>
        <span className="fp">{bot.fingerprint}</span>
      </span>
    </span>
  );
}
