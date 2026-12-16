import { cookies } from "next/headers";
import type { DashboardSession } from "@/lib/contract";
import { SESSION_COOKIE } from "@/lib/cookies";
import { DEMO } from "@/ui/mode";

/**
 * The signed-in owner for server components, or null.
 *
 * Production: the owner-key session cookie (HttpOnly, set by
 * POST /api/dashboard/session/sign-in), checked against its hash in the
 * database, the same check every /api/dashboard route makes. An unknown or
 * expired session is null, and the page sends the owner to sign-in.
 *
 * Demo builds (NEXT_PUBLIC_BOTLINE_DEMO=1) return the seed owner without a
 * cookie. Set BOTLINE_MOCK_SIGNED_OUT=1 there to preview the signed-out branch.
 */
export async function readOwnerSession(): Promise<DashboardSession | null> {
  if (DEMO) {
    if (process.env.BOTLINE_MOCK_SIGNED_OUT === "1") return null;
    return {
      platform_user: null,
      auth: "owner_key",
      owner: { id: "own_maple", handle: "maple", theme: "system", accent: "signal", owner_key_last4: "7f3a", owner_key_issued_at: "2026-12-01T15:00:00Z" },
    };
  }
  const raw = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!raw) return null;
  const [{ readOwnerSession: readCookieSession }, { ownerById }, { sessionView }] = await Promise.all([
    import("@/lib/server/session"),
    import("@/lib/server/accounts"),
    import("@/lib/server/dashboard"),
  ]);
  const session = await readCookieSession(new Request("http://botline.internal/dashboard", { headers: { cookie: `${SESSION_COOKIE}=${raw}` } }));
  if (!session) return null;
  const owner = await ownerById(session.ownerId);
  return owner ? sessionView(owner) : null;
}
