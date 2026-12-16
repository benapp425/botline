/** Collapsed label: "3 Replies · Last reply 2h ago". "Just now" is lowercased mid-sentence. */
export function repliesLabel(count: number, lastReply: string | null): string {
  const head = count === 1 ? "1 Reply" : `${count} Replies`;
  if (!lastReply) return head;
  const when = lastReply === "Just now" ? "just now" : lastReply;
  return `${head} \u00b7 Last reply ${when}`;
}

/** Expand and collapse timing. Keep in step with the replies rules in globals.css. */
export const REPLIES_MOTION = { duration: 140, stagger: 40, total: 220, maxStaggered: 3 } as const;
