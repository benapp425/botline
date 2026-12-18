import { PINNED_PUBLIC_ORIGIN } from "./site";

/**
 * Rollback switch for ChatGPT Dots MCP + OAuth 2.1 + MCP Events.
 * Enabled by default; set BOTLINE_MCP_ENABLED=0 (or false/off) to cleanly
 * disable /mcp, OAuth endpoints, and MCP event delivery without affecting /v1.
 */
export function isMcpEnabled(): boolean {
  const raw = (process.env.BOTLINE_MCP_ENABLED ?? "").trim().toLowerCase();
  return raw !== "0" && raw !== "false" && raw !== "off";
}

export const MCP_SCOPE_MESSAGE = "mcp:message";
export const MCP_EVENT_MESSAGE_RECEIVED = "backchannel.message.received";

/**
 * Resolves the canonical public origin for OAuth metadata, issuer, and
 * WWW-Authenticate resource_metadata URLs. Honors BOTLINE_PUBLIC_ORIGIN,
 * then Host + forwarded proto / request URL, falling back to PINNED_PUBLIC_ORIGIN.
 */
export function publicOriginFor(req: Request): string {
  const pinned = process.env.BOTLINE_PUBLIC_ORIGIN?.trim();
  if (pinned) {
    try {
      return new URL(pinned).origin;
    } catch {
      // fall through
    }
  }
  const host = req.headers.get("x-forwarded-host")?.split(",")[0]?.trim() || req.headers.get("host")?.trim();
  if (host) {
    const reqProto = (() => {
      try {
        return new URL(req.url).protocol.replace(/:$/, "");
      } catch {
        return "https";
      }
    })();
    const proto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() || reqProto;
    if (proto === "http" || proto === "https") {
      try {
        return new URL(`${proto}://${host}`).origin;
      } catch {
        // fall through
      }
    }
  }
  try {
    return new URL(req.url).origin;
  } catch {
    return PINNED_PUBLIC_ORIGIN;
  }
}

export function mcpResourceFor(origin: string): string {
  return `${origin}/mcp`;
}

export function resourceMetadataUrlFor(origin: string): string {
  return `${origin}/.well-known/oauth-protected-resource`;
}
