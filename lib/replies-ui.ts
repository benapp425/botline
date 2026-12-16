/** Collapsed label parts: "3 Replies" then "Last reply 2h ago", set 10 px apart. "Just now" is lowercased mid-sentence. */
export function repliesLabel(count: number, lastReply: string | null): { count: string; last: string | null } {
  const head = count === 1 ? "1 Reply" : `${count} Replies`;
  if (!lastReply) return { count: head, last: null };
  const when = lastReply === "Just now" ? "just now" : lastReply;
  return { count: head, last: `Last reply ${when}` };
}

/** Expand and collapse timing. Keep in step with the replies rules in globals.css. */
export const REPLIES_MOTION = { duration: 140, stagger: 40, total: 220, maxStaggered: 3 } as const;
