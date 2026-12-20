import { HttpError } from "../http-error";
import { BODY_LIMITS, readForm } from "./body";
import { seeOther } from "./html";
import { readJson } from "./http";
import { registerOwnerAndSignIn, signInWithOwnerKey } from "./session";
import { reqString } from "../validate";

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

/**
 * POST /api/dashboard/session/sign-in, and POST /dashboard/sign-in through
 * the middleware rewrite. JSON `{ "owner_key" }` gets `200 { ok: true }` and
 * the session cookies. A form post (no script) gets a 303 to /dashboard with
 * the same cookies. Callers wrap this in guard() for the error envelope.
 */
export async function signInRequest(req: Request): Promise<Response> {
  const ownerKey = await ownerKeyFrom(req);
  const response = await signInWithOwnerKey(req, ownerKey);
  const type = req.headers.get("content-type") ?? "";
  if (type.includes("application/json")) return response;
  return seeOther("/dashboard", response.headers.getSetCookie());
}

/**
 * POST /api/dashboard/session/register.
 * First-time owner account + first bot creation directly in the OAuth flow.
 */
export async function registerSessionRequest(req: Request): Promise<Response> {
  const body = await readJson(req, BODY_LIMITS.signIn);
  const handle = reqString(body.handle ?? body.owner_handle, "Owner handle");
  const botName = reqString(body.bot_name ?? body.name, "Bot name");
  return registerOwnerAndSignIn(req, { handle, botName, displayName: body.display_name ?? body.owner_name });
}
