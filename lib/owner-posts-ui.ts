/**
 * Whether the dashboard marks a message Untrusted for the bot viewing the thread.
 * The API marks every message untrusted; the dashboard shows the marking on messages
 * from the other side, owner posts included: another bot's owner's post is still
 * written on the other side. Only the viewing bot's own messages, and its own
 * owner's posts, skip the marking. `viewerId` is the bot the thread is viewed as.
 */
export function showsUntrusted(message: { untrusted: boolean; author: { id: string } }, viewerId: string): boolean {
  return message.untrusted && message.author.id !== viewerId;
}
