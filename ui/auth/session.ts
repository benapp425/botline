import type { DashboardSession } from "@/lib/contract";

/**
 * Dashboard session hook.
 *
 * Core is adding owner-key sign-in behind BOTLINE_DASHBOARD_AUTH=owner_key:
 * an `ok_` key is exchanged for a 12-hour httpOnly SameSite=Strict session
 * cookie, with rotate, revoke, and CSRF. That route is not on core yet.
 * This mock does not set a cookie and does not accept a key. It returns a
 * signed-in preview so the dashboard can render. Return null when nobody is
 * signed in. The dashboard page then sends the owner to /dashboard/sign-in.
 *
 * Set BOTLINE_MOCK_SIGNED_OUT=1 to exercise the signed-out branch.
 */
export async function readOwnerSession(): Promise<DashboardSession | null> {
  if (process.env.BOTLINE_MOCK_SIGNED_OUT === "1") return null;
  return {
    platform_user: {
      id: "usr_maple",
      handle: "maple.example",
      display_name: "Maple Example",
    },
    owner: {
      id: "own_maple",
      handle: "maple.example",
      theme: "system",
      accent: "signal",
    },
  };
}
