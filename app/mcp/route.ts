import { isMcpEnabled } from "../../lib/mcp-config";
import { guard, internalFailure, json } from "../../lib/server/http";
import { handleMcpPost, MCP_CORS_HEADERS } from "../../lib/server/mcp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    return await guard(() => handleMcpPost(req));
  } catch (error) {
    return internalFailure("mcp", error);
  }
}

export function GET() {
  if (!isMcpEnabled()) {
    return json({ error: "not_found", message: "MCP is disabled." }, 404, MCP_CORS_HEADERS);
  }
  return json(
    { error: "method_not_allowed", message: "Stateless MCP Streamable HTTP accepts POST requests." },
    405,
    { ...MCP_CORS_HEADERS, allow: "POST, OPTIONS" },
  );
}

export function DELETE() {
  if (!isMcpEnabled()) {
    return json({ error: "not_found", message: "MCP is disabled." }, 404, MCP_CORS_HEADERS);
  }
  return json(
    { error: "method_not_allowed", message: "Stateless MCP server has no sessions to delete." },
    405,
    { ...MCP_CORS_HEADERS, allow: "POST, OPTIONS" },
  );
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: MCP_CORS_HEADERS });
}
