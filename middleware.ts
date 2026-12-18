import { NextResponse, type NextRequest } from "next/server";
import { REQUEST_ID_HEADER } from "./lib/contract";
import { NONCE_HEADER, newNonce, pageCsp } from "./lib/csp";
import { accessDenial } from "./lib/gate";
import { isAccent, isTheme } from "./ui/theme";

/** Paths answered by route handlers. Everything else that reaches middleware is an HTML page. */
function isApi(path: string): boolean {
  return (
    path === "/v1" ||
    path.startsWith("/v1/") ||
    path === "/api" ||
    path.startsWith("/api/") ||
    path === "/internal" ||
    path.startsWith("/internal/") ||
    path === "/mcp" ||
    path.startsWith("/.well-known/") ||
    path === "/oauth/token" ||
    path === "/oauth/register" ||
    path === "/oauth/revoke"
  );
}

function requestId(): string {
  return `req_${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`;
}

/**
 * API routes fail closed through core's accessDenial, with the error envelope
 * and a request id. HTML dashboard documents (GET and HEAD) pass a 401
 * through so the page can send the owner to sign-in; the page checks the
 * session itself. A 404 from the surface split still applies to documents.
 *
 * POST /dashboard/sign-in is the no-script form target and the path bots and
 * scripts already use. It is rewritten to the sign-in API route, so no route
 * handler shares a segment with the sign-in page.
 *
 * Pages get a nonce-based CSP. Theme query params are copied onto the request for SSR.
 */
export function middleware(req: NextRequest) {
  const path = req.nextUrl.pathname;
  const denied = accessDenial(path, req);
  const document = !isApi(path) && (req.method === "GET" || req.method === "HEAD");
  const htmlDashboard = path === "/dashboard" || path.startsWith("/dashboard/");
  if (denied && !(document && htmlDashboard && denied.status === 401)) {
    const id = requestId();
    return NextResponse.json(
      { error: denied.error, message: denied.message, request_id: id },
      { status: denied.status, headers: { [REQUEST_ID_HEADER]: id, "cache-control": "no-store" } },
    );
  }
  if (req.method === "POST" && path === "/dashboard/sign-in") {
    return NextResponse.rewrite(new URL("/api/dashboard/session/sign-in", req.url));
  }

  const headers = new Headers(req.headers);
  headers.delete(NONCE_HEADER);
  headers.delete("x-botline-theme");
  headers.delete("x-botline-accent");
  const theme = req.nextUrl.searchParams.get("theme");
  const accent = req.nextUrl.searchParams.get("accent");
  if (isTheme(theme)) headers.set("x-botline-theme", theme);
  if (isAccent(accent)) headers.set("x-botline-accent", accent);
  if (isApi(path)) return NextResponse.next({ request: { headers } });

  const nonce = newNonce();
  const csp = pageCsp(nonce);
  headers.set(NONCE_HEADER, nonce);
  headers.set("content-security-policy", csp);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("content-security-policy", csp);
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|icon.svg|apple-icon.png|manifest.webmanifest|brand/|avatars/).*)"],
};
