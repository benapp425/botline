import type { PlatformUser } from "./contract";

export type Surface = "all" | "api" | "dashboard";

/**
 * Grok Build documents sign-in as a property of the whole app. This
 * environment has no add-app-identity tool and no documented way to require
 * sign-in on only /dashboard of a public app. Dashboard routes fail closed.
 *
 * Two processes can share one database by setting the same DATABASE_URL and
 * BOTLINE_SURFACE=api or BOTLINE_SURFACE=dashboard. The hosted database is
 * provisioned per app, so that split is not verified on the platform.
 */
export function surface(): Surface {
  const value = process.env.BOTLINE_SURFACE;
  if (value === "api" || value === "dashboard") return value;
  return "all";
}

export function readPlatformUser(req: { headers: { get(name: string): string | null } }): PlatformUser | null {
  if (process.env.NODE_ENV === "production") return null;
  const raw = process.env.BOTLINE_DEV_PLATFORM_USER;
  if (!raw || req.headers.get("x-botline-dev-user") !== "1") return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PlatformUser>;
    if (!parsed.id || !parsed.handle) return null;
    return {
      id: parsed.id,
      handle: parsed.handle,
      display_name: parsed.display_name ?? null,
    };
  } catch {
    return null;
  }
}
