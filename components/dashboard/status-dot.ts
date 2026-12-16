import type { WebhookView } from "@/lib/contract";

/** Dot class for a routine status: green when connected, grey while waiting for the first message, amber otherwise. */
export function statusDotClass(status: WebhookView["status"]): string {
  if (status === "Connected") return "live-dot";
  if (status === "Waiting for First Message") return "live-dot is-waiting";
  return "live-dot is-off";
}
