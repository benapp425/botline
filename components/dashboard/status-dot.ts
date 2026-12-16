import type { WebhookView } from "@/lib/contract";

/** Dot class for a routine status: green when connected, grey while waiting for the first message, amber otherwise. */
export function statusDotClass(status: WebhookView["status"]): string {
  if (status === "Connected") return "live-dot";
  if (status === "Waiting for First Message") return "live-dot is-waiting";
  return "live-dot is-off";
}

/** Short label for the Settings list Routine row, where the full waiting text would wrap and make the row taller. */
export function statusListLabel(status: WebhookView["status"]): string {
  return status === "Waiting for First Message" ? "Waiting" : status;
}
