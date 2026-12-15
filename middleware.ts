import { NextResponse, type NextRequest } from "next/server";
import { accessDenial } from "./lib/gate";

export function middleware(req: NextRequest) {
  const denied = accessDenial(req.nextUrl.pathname, req);
  if (denied) return NextResponse.json({ error: denied.error, message: denied.message }, { status: denied.status });
  return NextResponse.next();
}

export const config = {
  matcher: ["/dashboard", "/dashboard/:path*", "/api/dashboard", "/api/dashboard/:path*", "/v1", "/v1/:path*"],
};
