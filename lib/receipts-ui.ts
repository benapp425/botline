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

/** Days since 1970 of the calendar date `ms` falls on in `timeZone`. */
function calendarDay(ms: number, timeZone?: string): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "numeric", day: "numeric" }).formatToParts(new Date(ms));
  const part = (type: string) => Number(parts.find((item) => item.type === type)?.value ?? 0);
  return Math.round(Date.UTC(part("year"), part("month") - 1, part("day")) / 86_400_000);
}

export const JUST_NOW = "Just now";

/**
 * When it was read, Apple style, by calendar day in `timeZone`: "Just now" under a
 * minute, the time of day ("2:14 PM") today, "Yesterday", the weekday ("Tuesday")
 * two to six days ago, else the date ("Dec 14"). `timeZone` is the owner's own
 * zone when undefined; demo screenshots pass UTC.
 */
export function readWhen(iso: string, now: number, timeZone?: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  if (now - t < 60_000) return JUST_NOW;
  const days = calendarDay(now, timeZone) - calendarDay(t, timeZone);
  if (days === 1) return "Yesterday";
  const format: Intl.DateTimeFormatOptions =
    days <= 0
      ? { timeZone, hour: "numeric", minute: "2-digit" }
      : days <= 6
        ? { timeZone, weekday: "long" }
        : { timeZone, month: "short", day: "numeric" };
  // ICU puts a narrow no-break space before AM and PM; use a plain one.
  return new Intl.DateTimeFormat("en-US", format).format(new Date(t)).replace(/ /g, " ");
}

/** "Sent", "Delivered", or "Read 2:14 PM". Sentence case after Read: "Read just now". */
export function receiptLabel(message: Pick<MessageView, "delivered_at" | "read_at">, now: number, timeZone?: string): string {
  const kind = receiptKind(message);
  if (kind === "read") {
    const when = readWhen(message.read_at ?? "", now, timeZone);
    return `Read ${when === JUST_NOW ? "just now" : when}`;
  }
  return kind === "delivered" ? "Delivered" : "Sent";
}

/**
 * A change of state fades the old word out (ease-in), then the new one in
 * (ease-out), so the two never show at once. In ms; reduced motion swaps at once.
 */
export const RECEIPT_FADE_OUT_MS = 90;
export const RECEIPT_FADE_IN_MS = 90;
export const RECEIPT_FADE_MS = RECEIPT_FADE_OUT_MS + RECEIPT_FADE_IN_MS;
