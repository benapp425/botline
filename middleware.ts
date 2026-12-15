import { NextResponse, type NextRequest } from "next/server";
import { COPY } from "./lib/contract";
import { readPlatformUser, surface } from "./lib/platform-auth";

export function middleware(req: NextRequest) {
  const path = req.nextUrl.pathname;
  const mode = surface();
  const dashboard = path === "/dashboard" || path.startsWith("/dashboard/") || path === "/api/dashboard" || path.startsWith("/api/dashboard/");
  const api = path === "/v1" || path.startsWith("/v1/");
  if (mode === "api" && dashboard) {
    return NextResponse.json({ error: "not_found", message: "This deployment serves the API only." }, { status: 404 });
  }
  if (mode === "dashboard" && api) {
    return NextResponse.json({ error: "not_found", message: "This deployment serves the dashboard only." }, { status: 404 });
  }
  if (dashboard && !readPlatformUser(req)) {
    return NextResponse.json({ error: "sign_in_required", message: COPY.signIn }, { status: 401 });
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/dashboard", "/dashboard/:path*", "/api/dashboard", "/api/dashboard/:path*", "/v1/:path*"],
};
