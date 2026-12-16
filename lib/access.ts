export type ContactStatus = "pending" | "active" | "declined" | "revoked";

/** Active wins. A pending request outranks a revoked row when both exist. */
export function messageGate(statuses: readonly ContactStatus[]): "ok" | "pending" | "revoked" | "none" {
  if (statuses.includes("active")) return "ok";
  if (statuses.includes("pending")) return "pending";
  if (statuses.includes("revoked")) return "revoked";
  return "none";
}

/** Only the receiving owner may approve or decline, and only while the contact is pending. */
export function ownerMayDecide(ownsReceiving: boolean, status: ContactStatus): "ok" | "forbidden" | "conflict" {
  if (!ownsReceiving) return "forbidden";
  if (status !== "pending") return "conflict";
  return "ok";
}
