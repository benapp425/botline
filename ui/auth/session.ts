import type { DashboardSession } from "@/lib/contract";

/**
 * Platform sign-in hook.
 *
 * Core owns verification. GET /api/dashboard/session fails closed until a
 * verified platform user is present. Local preview of the API uses
 * BOTLINE_DEV_PLATFORM_USER plus the header `x-botline-dev-user: 1`, and
 * that header is ignored when NODE_ENV is production.
 *
 * This function is the dashboard gate. It returns a mock session so the
 * owner interface can render before the session route is wired. Return null
 * when nobody is signed in. The layout then shows the sign-in gate and does
 * not mount the product UI. Do not add a second login or password here.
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
