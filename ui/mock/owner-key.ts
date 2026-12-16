/**
 * Visibly fake owner key. Not a credential.
 * The real exchange (ok_ key for a 12h httpOnly SameSite=Strict cookie)
 * lands with core behind BOTLINE_DASHBOARD_AUTH=owner_key.
 *
 * The one-time reveal shows the key in groups of four so it can be read
 * back. Copy removes the spaces.
 */
export const EXAMPLE_OWNER_KEY_GROUPED = "ok_example_3c9d 2a7b 5e1f 04d8 a6c2 7f3a";
export const EXAMPLE_OWNER_KEY_MASKED = "ok_example_••••7f3a";
export const OWNER_KEY_LAST4 = "7f3a";
export const OWNER_KEY_ISSUED_AT = "2026-12-01T15:00:00Z";

export function ownerKeyForCopy(): string {
  return EXAMPLE_OWNER_KEY_GROUPED.replace(/ /g, "");
}

export function isExampleOwnerKey(value: string): boolean {
  return value.replace(/\s/g, "") === ownerKeyForCopy();
}
