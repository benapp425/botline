import { guard, internalFailure } from "../../../../lib/server/http";
import { assertMcpEnabled, OAUTH_CORS_HEADERS, oauthJson, protectedResourceMetadata } from "../../../../lib/server/oauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    return await guard(async () => {
      assertMcpEnabled();
      return oauthJson(protectedResourceMetadata(req), 200);
    });
  } catch (error) {
    return internalFailure("oauth-protected-resource-mcp", error);
  }
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: OAUTH_CORS_HEADERS });
}
