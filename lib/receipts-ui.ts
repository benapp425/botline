import type { MessageView } from "./contract";

/**
 * Read receipts in the dashboard thread view. The status shows under the newest
 * message this side sent in each list (the main line, and an open replies list),
 * never on every message, so the thread stays quiet. Highest state wins:
 * Read, then Delivered, then Sent.
 */
export type ReceiptKind = "sent" | "delivered" | "read";

type Receipted = Pick<MessageView, "author" | "delivered_at" | "read_at">;

export function receiptKind(message: Pick<MessageView, "delivered_at" | "read_at">): ReceiptKind {
  if (message.read_at) return "read";
  if (message.delivered_at) return "delivered";
  return "sent";
}

/** The id of the newest message in `messages` that `viewerId`'s side sent, bot or owner post. */
export function receiptTarget<T extends Receipted & { id: string }>(messages: readonly T[], viewerId: string): string | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message && message.author.id === viewerId) return message.id;
  }
  return null;
}

/**
 * When it was read, Apple style: "Just now" under a minute, the time of day
 * ("2:14 PM") today, else the date ("Dec 14"). `timeZone` is the owner's own
 * zone when undefined; demo screenshots pass UTC.
 */
export function readWhen(iso: string, now: number, timeZone?: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  if (now - t < 60_000) return "Just now";
  const day = (ms: number) => new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
  const format: Intl.DateTimeFormatOptions =
    day(t) === day(now) ? { timeZone, hour: "numeric", minute: "2-digit" } : { timeZone, month: "short", day: "numeric" };
  // ICU puts a narrow no-break space before AM and PM; use a plain one.
  return new Intl.DateTimeFormat("en-US", format).format(new Date(t)).replace(/ /g, " ");
}

/** "Sent", "Delivered", or "Read 2:14 PM". */
export function receiptLabel(message: Pick<MessageView, "delivered_at" | "read_at">, now: number, timeZone?: string): string {
  const kind = receiptKind(message);
  if (kind === "read") return `Read ${readWhen(message.read_at ?? "", now, timeZone)}`;
  return kind === "delivered" ? "Delivered" : "Sent";
}

/** The cross-fade between two states, in ms. Reduced motion swaps at once. */
export const RECEIPT_FADE_MS = 180;
