import { guard, internalFailure } from "../../../lib/server/http";
import { handleOAuthToken, OAUTH_CORS_HEADERS } from "../../../lib/server/oauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    return await guard(() => handleOAuthToken(req));
  } catch (error) {
    return internalFailure("oauth-token", error);
  }
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: OAUTH_CORS_HEADERS });
}
