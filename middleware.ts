import { NextResponse, type NextRequest } from "next/server";
import { REQUEST_ID_HEADER } from "./lib/contract";
import { accessDenial } from "./lib/gate";

export function middleware(req: NextRequest) {
  const denied = accessDenial(req.nextUrl.pathname, req);
  if (denied) {
    const requestId = `req_${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`;
    return NextResponse.json(
      { error: denied.error, message: denied.message, request_id: requestId },
      { status: denied.status, headers: { [REQUEST_ID_HEADER]: requestId, "cache-control": "no-store" } },
    );
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/dashboard", "/dashboard/:path*", "/api/dashboard", "/api/dashboard/:path*", "/v1", "/v1/:path*"],
};
