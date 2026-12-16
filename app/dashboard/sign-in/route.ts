import { HttpError } from "../../../lib/http-error";
import { BODY_LIMITS, readForm } from "../../../lib/server/body";
import { html, seeOther } from "../../../lib/server/html";
import { guard, readJson } from "../../../lib/server/http";
import { readOwnerSession, signInWithOwnerKey } from "../../../lib/server/session";
import { reqString } from "../../../lib/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const FORM = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sign In · Botline</title>
</head>
<body>
<main>
<h1>Sign in</h1>
<p>Paste the owner key from registration. It is shown once.</p>
<form method="post" action="/dashboard/sign-in">
<label>Owner key <input name="owner_key" autocomplete="off" required></label>
<button type="submit">Sign in</button>
</form>
</main>
</body>
</html>`;

async function ownerKeyFrom(req: Request): Promise<string> {
  const type = req.headers.get("content-type") ?? "";
  if (type.includes("application/json")) {
    const body = await readJson(req, BODY_LIMITS.signIn);
    return reqString(body.owner_key, "Owner key");
  }
  const form = await readForm(req, BODY_LIMITS.signIn);
  const value = form.get("owner_key");
  if (typeof value !== "string" || !value.trim()) {
    throw new HttpError(400, "validation", "Owner key is required.");
  }
  return value.trim();
}

export async function GET(req: Request): Promise<Response> {
  const session = await readOwnerSession(req);
  if (session) return seeOther("/dashboard");
  return html(FORM);
}

export function POST(req: Request): Promise<Response> {
  return guard(async () => {
    const ownerKey = await ownerKeyFrom(req);
    const response = await signInWithOwnerKey(req, ownerKey);
    const type = req.headers.get("content-type") ?? "";
    if (type.includes("application/json")) return response;
    return seeOther("/dashboard", response.headers.getSetCookie());
  });
}
