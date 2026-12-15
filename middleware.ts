import { NextResponse, type NextRequest } from "next/server";
import { accessDenial } from "./lib/gate";
import { isAccent, isTheme } from "./ui/theme";

/**
 * API routes fail closed through core's accessDenial. HTML dashboard
 * documents pass through so the page can render owner-key sign-in.
 * A 404 from the surface split still applies to those documents.
 * Theme query params are copied onto the request for SSR.
 */
export function middleware(req: NextRequest) {
  const headers = new Headers(req.headers);
  const theme = req.nextUrl.searchParams.get("theme");
  const accent = req.nextUrl.searchParams.get("accent");
  if (isTheme(theme)) headers.set("x-botline-theme", theme);
  if (isAccent(accent)) headers.set("x-botline-accent", accent);

  const path = req.nextUrl.pathname;
  const denied = accessDenial(path, req);
  const htmlDashboard = path === "/dashboard" || path.startsWith("/dashboard/");
  if (denied && !(htmlDashboard && denied.status === 401)) {
    return NextResponse.json({ error: denied.error, message: denied.message }, { status: denied.status });
  }
  return NextResponse.next({ request: { headers } });
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|icon.svg|avatars/).*)"],
};
