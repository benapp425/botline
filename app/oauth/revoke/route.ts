import { guard, internalFailure } from "../../../lib/server/http";
import { handleOAuthRevoke, OAUTH_CORS_HEADERS } from "../../../lib/server/oauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    return await guard(() => handleOAuthRevoke(req));
  } catch (error) {
    return internalFailure("oauth-revoke", error);
  }
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: OAUTH_CORS_HEADERS });
}
