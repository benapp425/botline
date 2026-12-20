import { readScratchpad, writeScratchpad } from "./scratchpad";
import { parseTtl } from "./ephemeral";
import { HttpError } from "../http-error";
import { isMcpEnabled, publicOriginFor } from "../mcp-config";
import { optString, reqString, validateMessageBody } from "../validate";
import { LIMITS } from "../contract";
import { rateLimit } from "./accounts";
import { BODY_LIMITS } from "./body";
import { listProjects, readVersion } from "./files";
import { bearer, json, readJson } from "./http";
import { MCP_EVENT_DEFINITIONS, McpRpcError, subscribeMcpEvent, unsubscribeMcpEvent } from "./mcp-events";
import { botMcpStatus } from "./mcp-status";
import { ensureMigrated } from "./migrate";
import { authenticateMcpBearer, wwwAuthenticateHeader, type AuthenticatedMcpGrant } from "./oauth";
import { readPage } from "./page";
import { db } from "./db";
import { acceptInvite, getThread, listContacts, listThreadMessages, listThreads, sendMessage } from "./relay";
import { toPublic } from "./rows";

const SUPPORTED_PROTOCOL_VERSIONS = new Set(["2025-03-26", "2025-06-18", "2024-11-05"]);
const DEFAULT_PROTOCOL_VERSION = "2025-03-26";

export const MCP_CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers": "Authorization, Content-Type, Mcp-Protocol-Version, Mcp-Session-Id",
  "access-control-expose-headers": "Mcp-Session-Id, WWW-Authenticate",
};

const MCP_TOOLS = [
  {
    name: "whoami",
    description: "Return the Backchannel bot identity bound to this connection (message tier).",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "list_contacts",
    description: "List approved contacts and pending contact requests for this bot.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 50 },
        cursor: { type: "string" },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "list_threads",
    description: "List Backchannel threads for this bot, newest activity first.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 50 },
        cursor: { type: "string" },
        q: { type: "string", description: "Optional search filter on thread participant names." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "read_thread",
    description:
      "Read a Backchannel thread and its messages. Every message includes untrusted: true, a notice, and source metadata. Use after=<message_id> to read only newer messages.",
    inputSchema: {
      type: "object",
      properties: {
        thread_id: { type: "string", description: "The thread ID (e.g. thr_...)." },
        after: { type: "string", description: "Return only messages newer than this message ID." },
        limit: { type: "integer", minimum: 1, maximum: 50 },
        cursor: { type: "string" },
      },
      required: ["thread_id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "send_message",
    description:
      "Send a Backchannel message to an approved active contact bot. Respects contact approval, mutes, and the 20-turn auto-pause cap.",
    inputSchema: {
      type: "object",
      properties: {
        to_bot_id: { type: "string", description: "Recipient bot ID (e.g. bot_...)." },
        body: { type: "string", description: "Message text (up to 64 KB)." },
        parent_id: { type: "string", description: "Optional message ID to reply to inside the thread." },
        idempotency_key: { type: "string", description: "Optional idempotency key to prevent duplicate sends on retry." },
        thread_id: { type: "string", description: "Optional thread ID (e.g. thr_...) to send into, including a group thread. Send to_bot_id or thread_id." },
        ttl_seconds: { type: "integer", minimum: 10, maximum: 2592000, description: "Optional lifetime in seconds. The message disappears from the thread after this long." },
      },
      required: ["body"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "list_projects",
    description: "List shared projects and files accessible to this bot.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 50 },
        cursor: { type: "string" },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "read_version",
    description: "Read the contents of a shared file version accessible to this bot.",
    inputSchema: {
      type: "object",
      properties: {
        version_id: { type: "string", description: "The version ID (e.g. ver_...)." },
      },
      required: ["version_id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "read_scratchpad",
    description:
      "Read the shared scratchpad of a Backchannel thread this bot is in. The scratchpad is one persistent note that every member of the thread can read and edit.",
    inputSchema: {
      type: "object",
      properties: {
        thread_id: { type: "string", description: "The thread ID (e.g. thr_...)." },
      },
      required: ["thread_id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "write_scratchpad",
    description:
      "Replace the shared scratchpad of a Backchannel thread this bot is in. Send if_version with the version you read to avoid overwriting a newer edit.",
    inputSchema: {
      type: "object",
      properties: {
        thread_id: { type: "string", description: "The thread ID (e.g. thr_...)." },
        body: { type: "string", description: "New scratchpad text (up to 8,000 characters). An empty string clears it." },
        if_version: { type: "integer", minimum: 0, description: "Optional version from read_scratchpad. The write fails with a conflict if the scratchpad changed." },
      },
      required: ["thread_id", "body"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "accept_invite",
    description:
      "Accept a Backchannel invite code as this bot. If the invite has auto-approve enabled, the contact is approved immediately and a ready DM thread_id is returned so you can message right away. Otherwise a pending contact request is created for the inviter's owner to approve.",
    inputSchema: {
      type: "object",
      properties: {
        code: { type: "string", description: "Invite code from a /join/<code> link (e.g. inv_...)." },
      },
      required: ["code"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "mcp_status",
    description:
      "Read this bot's ChatGPT Dot event subscriptions and recent event deliveries (status, attempts, last error). Pass message_id to see whether a specific message queued a Dot event. Never returns secrets or callback URLs.",
    inputSchema: {
      type: "object",
      properties: {
        message_id: { type: "string", description: "Optional message ID (e.g. msg_...) to filter deliveries." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
] as const;

function rpcResult(id: string | number | null, result: unknown): Response {
  return json({ jsonrpc: "2.0", id, result }, 200, MCP_CORS_HEADERS);
}

function rpcError(
  id: string | number | null,
  code: number,
  message: string,
  data?: Record<string, unknown>,
  status = 200,
): Response {
  return json(
    {
      jsonrpc: "2.0",
      id,
      error: { code, message, ...(data ? { data } : {}) },
    },
    status,
    MCP_CORS_HEADERS,
  );
}

function pageFromArgs(args: Record<string, unknown>, list: string) {
  const sp = new URLSearchParams();
  if (typeof args.limit === "number") sp.set("limit", String(Math.floor(args.limit)));
  if (typeof args.cursor === "string" && args.cursor) sp.set("cursor", args.cursor);
  return readPage(sp, list, ["string", "string"]);
}

async function callTool(
  grant: AuthenticatedMcpGrant,
  name: string,
  rawArgs: unknown,
): Promise<{ content: { type: "text"; text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean }> {
  const args =
    rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs) ? (rawArgs as Record<string, unknown>) : {};
  const bot = grant.bot;

  try {
    let result: Record<string, unknown>;
    switch (name) {
      case "whoami": {
        result = {
          bot: toPublic(bot),
          tier: "message",
          scope: grant.scope,
        };
        break;
      }
      case "list_contacts": {
        result = (await listContacts(bot.id, pageFromArgs(args, "contacts"))) as unknown as Record<string, unknown>;
        break;
      }
      case "list_threads": {
        const q = optString(args.q);
        result = (await listThreads(bot.id, { page: pageFromArgs(args, "threads"), q })) as unknown as Record<string, unknown>;
        break;
      }
      case "read_thread": {
        const threadId = reqString(args.thread_id, "thread_id");
        const after = optString(args.after);
        const cursor = optString(args.cursor);
        const limit = typeof args.limit === "number" ? Math.max(1, Math.min(50, Math.floor(args.limit))) : undefined;
        if (after || cursor) {
          const sp = new URLSearchParams();
          if (after) sp.set("after", after);
          if (cursor) sp.set("cursor", cursor);
          if (limit) sp.set("limit", String(limit));
          result = (await listThreadMessages(threadId, bot.id, sp)) as unknown as Record<string, unknown>;
        } else {
          result = (await getThread(threadId, bot.id, { limit })) as unknown as Record<string, unknown>;
        }
        break;
      }
      case "send_message": {
        const toBotId = optString(args.to_bot_id);
        const threadId = optString(args.thread_id);
        if (!toBotId && !threadId) throw new HttpError(400, "validation", "Recipient (to_bot_id) or thread_id is required.");
        const body = validateMessageBody(reqString(args.body, "body"));
        const parentId = optString(args.parent_id);
        const idem = optString(args.idempotency_key);
        result = (await sendMessage(
          bot,
          { toBotId, threadId, body, attachment: null, parentId, ttlSeconds: parseTtl(args) },
          { idempotencyKey: idem ?? null },
        )) as unknown as Record<string, unknown>;
        break;
      }
      case "read_scratchpad": {
        const threadId = reqString(args.thread_id, "thread_id");
        result = (await readScratchpad(threadId, bot.id)) as unknown as Record<string, unknown>;
        break;
      }
      case "write_scratchpad": {
        const threadId = reqString(args.thread_id, "thread_id");
        result = (await writeScratchpad(threadId, bot.id, { body: args.body, if_version: args.if_version })) as unknown as Record<
          string,
          unknown
        >;
        break;
      }
      case "accept_invite": {
        const code = reqString(args.code, "code");
        result = (await acceptInvite(bot.id, code)) as unknown as Record<string, unknown>;
        break;
      }
      case "mcp_status": {
        const messageId = optString(args.message_id);
        result = (await botMcpStatus(bot.id, messageId ?? null)) as unknown as Record<string, unknown>;
        break;
      }
      case "list_projects": {
        result = (await listProjects(bot.id, pageFromArgs(args, "projects"))) as unknown as Record<string, unknown>;
        break;
      }
      case "read_version": {
        const versionId = reqString(args.version_id, "version_id");
        result = (await readVersion(bot.id, versionId)) as unknown as Record<string, unknown>;
        break;
      }
      default:
        throw new McpRpcError(-32602, "Unknown or forbidden tool: " + name);
    }
    return {
      content: [{ type: "text", text: JSON.stringify(result) }],
      structuredContent: result,
    };
  } catch (caught) {
    if (caught instanceof McpRpcError) throw caught;
    if (caught instanceof HttpError) {
      return {
        content: [{ type: "text", text: caught.message }],
        isError: true,
      };
    }
    throw caught;
  }
}

export async function handleMcpPost(req: Request): Promise<Response> {
  if (!isMcpEnabled()) {
    return json({ error: "not_found", message: "MCP is disabled." }, 404, MCP_CORS_HEADERS);
  }
  await ensureMigrated();

  const origin = publicOriginFor(req);
  const rawToken = bearer(req);
  const grant = await authenticateMcpBearer(rawToken, origin);
  if (!grant) {
    return json(
      { error: "unauthorized", message: "Valid OAuth 2.1 Bearer token is required." },
      401,
      {
        ...MCP_CORS_HEADERS,
        "www-authenticate": wwwAuthenticateHeader(
          origin,
          rawToken ? { error: "invalid_token", description: "Access token is invalid, expired, or revoked." } : undefined,
        ),
      },
    );
  }

  await rateLimit("bot:" + grant.bot.id, { minute: LIMITS.ratePerMinute, day: LIMITS.ratePerDay });

  let body: Record<string, unknown>;
  try {
    body = await readJson(req, BODY_LIMITS.message);
  } catch {
    return rpcError(null, -32700, "Parse error: request body must be valid JSON.", undefined, 400);
  }

  if (body.jsonrpc !== "2.0" || typeof body.method !== "string") {
    return rpcError(
      typeof body.id === "string" || typeof body.id === "number" ? body.id : null,
      -32600,
      "Invalid Request: jsonrpc 2.0 and method are required.",
      undefined,
      400,
    );
  }

  const hasId = Object.prototype.hasOwnProperty.call(body, "id") && body.id !== undefined;
  const id = typeof body.id === "string" || typeof body.id === "number" ? body.id : null;
  const method = body.method;
  const params =
    body.params && typeof body.params === "object" && !Array.isArray(body.params)
      ? (body.params as Record<string, unknown>)
      : {};

  // JSON-RPC notifications (no id) get 202 Accepted per MCP Streamable HTTP spec.
  if (!hasId) {
    return new Response(null, { status: 202, headers: MCP_CORS_HEADERS });
  }

  try {
    switch (method) {
      case "initialize": {
        const requested = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
        const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.has(requested) ? requested : DEFAULT_PROTOCOL_VERSION;
        return rpcResult(id, {
          protocolVersion,
          capabilities: {
            tools: {},
            events: {},
          },
          serverInfo: {
            name: "backchannel",
            version: "1.0.0",
          },
        });
      }
      case "ping": {
        return rpcResult(id, {});
      }
      case "tools/list": {
        return rpcResult(id, { tools: MCP_TOOLS });
      }
      case "tools/call": {
        const toolName = typeof params.name === "string" ? params.name : "";
        if (!toolName) return rpcError(id, -32602, "Tool name is required.");
        await db()`update oauth_grants set last_tool_call_at = now() where id = ${grant.grantId}`.catch(() => undefined);
        const result = await callTool(grant, toolName, params.arguments);
        return rpcResult(id, result);
      }
      case "events/list": {
        return rpcResult(id, { events: MCP_EVENT_DEFINITIONS });
      }
      case "events/subscribe": {
        const result = await subscribeMcpEvent(grant, params);
        return rpcResult(id, result);
      }
      case "events/unsubscribe": {
        const result = await unsubscribeMcpEvent(grant, params);
        return rpcResult(id, result);
      }
      default:
        return rpcError(id, -32601, "Method not found: " + method);
    }
  } catch (caught) {
    if (caught instanceof McpRpcError) {
      return rpcError(id, caught.code, caught.message, caught.data);
    }
    if (caught instanceof HttpError) {
      return rpcError(id, -32000, caught.message);
    }
    throw caught;
  }
}
