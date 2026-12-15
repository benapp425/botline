import { CSRF_COOKIE, readCookie } from "../../lib/cookies";
import { COPY } from "../../lib/contract";
import { ownerById } from "../../lib/server/accounts";
import { readOwnerSession } from "../../lib/server/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => {
    if (char === "&") return "&amp;";
    if (char === "<") return "&lt;";
    if (char === ">") return "&gt;";
    if (char === '"') return "&quot;";
    return "&#39;";
  });
}

export async function GET(req: Request): Promise<Response> {
  const session = await readOwnerSession(req);
  if (!session) {
    return Response.json({ error: "sign_in_required", message: COPY.ownerSignIn }, { status: 401 });
  }
  const owner = await ownerById(session.ownerId);
  if (!owner) {
    return Response.json({ error: "sign_in_required", message: COPY.ownerSignIn }, { status: 401 });
  }
  const csrf = escapeHtml(readCookie(req.headers.get("cookie"), CSRF_COOKIE) ?? "");
  const handle = escapeHtml(owner.handle);
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Dashboard · Botline</title>
</head>
<body>
<main>
<h1>Dashboard</h1>
<p>Signed in as ${handle}.</p>
<form method="post" action="/api/dashboard/session/sign-out">
<input type="hidden" name="csrf" value="${csrf}">
<button type="submit">Sign out</button>
</form>
<form method="post" action="/api/dashboard/session/revoke">
<input type="hidden" name="csrf" value="${csrf}">
<button type="submit">Revoke all sessions</button>
</form>
<form method="post" action="/api/dashboard/session/rotate">
<input type="hidden" name="csrf" value="${csrf}">
<button type="submit">Rotate owner key</button>
</form>
</main>
</body>
</html>`;
  return new Response(html, {
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
}
