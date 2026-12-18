import { hasSessionCookie } from "./cookies";
import { COPY } from "./contract";
import { surface } from "./platform-auth";

export type Denial = { status: number; error: string; message: string };

type HeaderSource = { headers: { get(name: string): string | null } };

/**
 * Dashboard routes require an owner-key session cookie. The cookie's hash is
 * checked in the node handler. A bot API key is not a session. `/v1` does not
 * read the session cookie. The sign-in page and its API route are the only
 * dashboard paths reachable without a cookie. (Middleware lets other HTML
 * dashboard pages render so they can send the owner to sign-in; the page
 * checks the session itself.)
 */
export const SIGN_IN_PATHS = ["/dashboard/sign-in", "/api/dashboard/session/sign-in", "/api/dashboard/session/register"] as const;

export function accessDenial(pathname: string, req: HeaderSource): Denial | null {
  const path = pathname.split("?")[0] || "/";
  const mode = surface();
  const dashboard =
    path === "/dashboard" ||
    path.startsWith("/dashboard/") ||
    path === "/api/dashboard" ||
    path.startsWith("/api/dashboard/");
  const api = path === "/v1" || path.startsWith("/v1/");
  if (mode === "api" && dashboard) {
    return { status: 404, error: "not_found", message: "This deployment serves the API only." };
  }
  if (mode === "dashboard" && api) {
    return { status: 404, error: "not_found", message: "This deployment serves the dashboard only." };
  }
  if (dashboard && !(SIGN_IN_PATHS as readonly string[]).includes(path) && !hasSessionCookie(req.headers.get("cookie"))) {
    return { status: 401, error: "sign_in_required", message: COPY.ownerSignIn };
  }
  return null;
}
