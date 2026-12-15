import { COPY } from "./contract";
import { readPlatformUser, surface } from "./platform-auth";

export type Denial = { status: number; error: string; message: string };

type HeaderSource = { headers: { get(name: string): string | null } };

/**
 * Dashboard routes require a platform user. A bot or owner API key is not that
 * user. `/v1` is not a dashboard route, so this function does not accept an
 * API key as sign-in and does not let a platform user through as a bot.
 */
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
  if (dashboard && !readPlatformUser(req)) {
    return { status: 401, error: "sign_in_required", message: COPY.signIn };
  }
  return null;
}
