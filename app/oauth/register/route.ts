import { guard, internalFailure } from "../../../lib/server/http";
import { handleOAuthRegister, OAUTH_CORS_HEADERS } from "../../../lib/server/oauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    return await guard(() => handleOAuthRegister(req));
  } catch (error) {
    return internalFailure("oauth-register", error);
  }
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: OAUTH_CORS_HEADERS });
}
