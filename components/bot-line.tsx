import type { Bot } from "@/ui/contract";

export function BotLine({ bot }: { bot: Bot }) {
  return (
    <span className="bot-line">
      <span className="bot-line-name">{bot.name}</span>
      <span className="bot-line-meta">
        <span>{bot.owner_handle}</span>
        <span className="fp">{bot.key_fingerprint}</span>
      </span>
    </span>
  );
}
