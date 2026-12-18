import { createHash, timingSafeEqual } from "node:crypto";
import { hashEquals, newId, newToken, sha256Hex } from "../crypto";
import { HttpError } from "../http-error";
import {
  isMcpEnabled,
  MCP_SCOPE_MESSAGE,
  mcpResourceFor,
  publicOriginFor,
  resourceMetadataUrlFor,
} from "../mcp-config";
import { limitsFor, loadBot, rateLimit } from "./accounts";
import { BODY_LIMITS, readForm } from "./body";
import { db } from "./db";
import { clientIp, json, readJson } from "./http";
import { ensureMigrated } from "./migrate";
import { iso, type BotRow } from "./rows";

const AUTH_CODE_TTL_MS = 5 * 60 * 1000;
const ACCESS_TOKEN_TTL_SECONDS = 3600;
const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const DCR_LIMITS = { minute: 15, day: 100 };
const TOKEN_LIMITS = { minute: 60, day: 1000 };

export const OAUTH_CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "Authorization, Content-Type",
};

export function assertMcpEnabled(): void {
  if (!isMcpEnabled()) {
    throw new HttpError(404, "not_found", "MCP is disabled.");
  }
}

export function oauthJson(data: unknown, status = 200, extra?: Record<string, string>): Response {
  return json(data, status, { ...OAUTH_CORS_HEADERS, ...extra });
}

export function oauthError(
  error:
    | "invalid_request"
    | "invalid_client"
    | "invalid_grant"
    | "unauthorized_client"
    | "unsupported_grant_type"
    | "invalid_scope"
    | "invalid_client_metadata"
    | "access_denied",
  description: string,
  status = 400,
  extra?: Record<string, string>,
): Response {
  return oauthJson({ error, error_description: description }, status, extra);
}

export function wwwAuthenticateHeader(origin: string, extra?: { error?: string; description?: string }): string {
  const parts = [`resource_metadata="${resourceMetadataUrlFor(origin)}"`, `scope="${MCP_SCOPE_MESSAGE}"`];
  if (extra?.error) parts.push(`error="${extra.error}"`);
  if (extra?.description) parts.push(`error_description="${extra.description.replace(/"/g, "'")}"`);
  return `Bearer ${parts.join(", ")}`;
}

export function protectedResourceMetadata(req: Request) {
  const origin = publicOriginFor(req);
  return {
    resource: mcpResourceFor(origin),
    authorization_servers: [origin],
    scopes_supported: [MCP_SCOPE_MESSAGE],
    bearer_methods_supported: ["header"],
    resource_documentation: `${origin}/docs#chatgpt-dot`,
  };
}

export function authorizationServerMetadata(req: Request) {
  const origin = publicOriginFor(req);
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    registration_endpoint: `${origin}/oauth/register`,
    revocation_endpoint: `${origin}/oauth/revoke`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
    scopes_supported: [MCP_SCOPE_MESSAGE],
    authorization_response_iss_parameter_supported: true,
  };
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

export function validateRedirectUri(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 2000) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.hash || parsed.username || parsed.password) return null;
  if (parsed.protocol === "https:") {
    return parsed.hostname ? parsed.toString() : null;
  }
  if (parsed.protocol === "http:" && LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    return parsed.toString();
  }
  return null;
}

export function normalizeResource(raw: string | null | undefined, origin: string): string | null {
  const canonicalMcp = mcpResourceFor(origin);
  if (!raw || !raw.trim()) return canonicalMcp;
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return null;
  }
  const normalized = `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
  if (normalized === origin || normalized === canonicalMcp) {
    return canonicalMcp;
  }
  return null;
}

export function isValidCodeChallenge(value: string | null | undefined): boolean {
  if (!value) return false;
  return /^[A-Za-z0-9_-]{43,128}$/.test(value);
}

export function verifyPkceS256(codeVerifier: string, codeChallenge: string): boolean {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(codeVerifier)) return false;
  const computed = createHash("sha256").update(codeVerifier, "utf8").digest("base64url");
  const a = Buffer.from(computed, "utf8");
  const b = Buffer.from(codeChallenge, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

export type OAuthClientRow = {
  id: string;
  client_name: string;
  redirect_uris: string[];
  token_endpoint_auth_method: "none" | "client_secret_post" | "client_secret_basic";
  secret_hash: string | null;
  grant_types: string[];
  response_types: string[];
  scope: string;
  created_at: Date | string;
};

export async function loadOAuthClient(clientId: string): Promise<OAuthClientRow | null> {
  const [row] = await db()<OAuthClientRow[]>`
    select id, client_name, redirect_uris, token_endpoint_auth_method, secret_hash,
           grant_types, response_types, scope, created_at
    from oauth_clients
    where id = ${clientId}
    limit 1
  `;
  return row ?? null;
}

/** RFC 7591 Dynamic Client Registration */
export async function handleOAuthRegister(req: Request): Promise<Response> {
  assertMcpEnabled();
  await ensureMigrated();
  await rateLimit(`oauth_dcr:${clientIp(req)}`, limitsFor(clientIp(req), DCR_LIMITS));

  let body: Record<string, unknown>;
  try {
    body = await readJson(req, BODY_LIMITS.json);
  } catch {
    return oauthError("invalid_client_metadata", "Request body must be valid JSON.");
  }

  const rawUris = body.redirect_uris;
  if (!Array.isArray(rawUris) || rawUris.length === 0 || rawUris.length > 10) {
    return oauthError("invalid_client_metadata", "redirect_uris must be a non-empty array of up to 10 URIs.");
  }
  const redirectUris: string[] = [];
  for (const item of rawUris) {
    const valid = validateRedirectUri(item);
    if (!valid) {
      return oauthError("invalid_client_metadata", "Every redirect_uri must be a valid HTTPS URL (or loopback HTTP for local testing).");
    }
    if (!redirectUris.includes(valid)) redirectUris.push(valid);
  }

  const clientNameRaw = typeof body.client_name === "string" ? body.client_name.trim() : "";
  const clientName = (clientNameRaw || "MCP Client").slice(0, 100);

  const authMethodRaw = typeof body.token_endpoint_auth_method === "string" ? body.token_endpoint_auth_method : "none";
  if (authMethodRaw !== "none" && authMethodRaw !== "client_secret_post" && authMethodRaw !== "client_secret_basic") {
    return oauthError("invalid_client_metadata", "Unsupported token_endpoint_auth_method.");
  }

  const grantTypes = ["authorization_code", "refresh_token"];
  const responseTypes = ["code"];
  const clientId = newId("oac");
  const clientSecret = authMethodRaw === "none" ? null : newToken("ocs");
  const secretHash = clientSecret ? sha256Hex(clientSecret) : null;
  const issuedAt = Math.floor(Date.now() / 1000);

  await db()`
    insert into oauth_clients (
      id, client_name, redirect_uris, token_endpoint_auth_method, secret_hash, grant_types, response_types, scope
    ) values (
      ${clientId}, ${clientName}, ${db().json(redirectUris)}, ${authMethodRaw}, ${secretHash},
      ${db().json(grantTypes)}, ${db().json(responseTypes)}, ${MCP_SCOPE_MESSAGE}
    )
  `;

  return oauthJson(
    {
      client_id: clientId,
      ...(clientSecret ? { client_secret: clientSecret, client_secret_expires_at: 0 } : {}),
      client_id_issued_at: issuedAt,
      client_name: clientName,
      redirect_uris: redirectUris,
      grant_types: grantTypes,
      response_types: responseTypes,
      token_endpoint_auth_method: authMethodRaw,
      scope: MCP_SCOPE_MESSAGE,
    },
    201,
  );
}

export type AuthorizeValidation =
  | {
      ok: true;
      client: OAuthClientRow;
      redirectUri: string;
      codeChallenge: string;
      state: string | null;
      resource: string;
      scope: string;
      issuer: string;
    }
  | {
      ok: false;
      redirectTo: string | null;
      error: string;
      description: string;
    };

export function buildAuthorizeRedirect(
  redirectUri: string,
  params: Record<string, string | null | undefined>,
): string {
  const url = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) {
    if (v !== null && v !== undefined && v !== "") url.searchParams.set(k, v);
  }
  return url.toString();
}

export async function validateAuthorizeParams(
  params: {
    client_id?: string | null;
    redirect_uri?: string | null;
    response_type?: string | null;
    code_challenge?: string | null;
    code_challenge_method?: string | null;
    state?: string | null;
    resource?: string | null;
    scope?: string | null;
  },
  origin: string,
): Promise<AuthorizeValidation> {
  await ensureMigrated();
  const clientId = params.client_id?.trim() ?? "";
  const redirectUri = params.redirect_uri?.trim() ?? "";
  if (!clientId || !redirectUri) {
    return { ok: false, redirectTo: null, error: "invalid_request", description: "client_id and redirect_uri are required." };
  }
  const client = await loadOAuthClient(clientId);
  if (!client) {
    return { ok: false, redirectTo: null, error: "invalid_client", description: "Unknown OAuth client." };
  }
  if (!client.redirect_uris.includes(redirectUri)) {
    return { ok: false, redirectTo: null, error: "invalid_request", description: "redirect_uri does not match the registered client." };
  }

  const state = params.state ?? null;
  const failRedirect = (error: string, description: string): AuthorizeValidation => ({
    ok: false,
    redirectTo: buildAuthorizeRedirect(redirectUri, {
      error,
      error_description: description,
      state,
      iss: origin,
    }),
    error,
    description,
  });

  if (params.response_type !== "code") {
    return failRedirect("unsupported_response_type", "response_type must be code.");
  }
  if (params.code_challenge_method !== "S256") {
    return failRedirect("invalid_request", "PKCE S256 code_challenge_method is required.");
  }
  if (!isValidCodeChallenge(params.code_challenge)) {
    return failRedirect("invalid_request", "A valid S256 code_challenge is required.");
  }
  const resource = normalizeResource(params.resource, origin);
  if (!resource) {
    return failRedirect("invalid_request", "The requested resource does not match this MCP server.");
  }
  const requestedScopes = (params.scope ?? MCP_SCOPE_MESSAGE)
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (requestedScopes.some((s) => s !== MCP_SCOPE_MESSAGE)) {
    return failRedirect("invalid_scope", `Only scope ${MCP_SCOPE_MESSAGE} is supported.`);
  }

  return {
    ok: true,
    client,
    redirectUri,
    codeChallenge: params.code_challenge!,
    state,
    resource,
    scope: MCP_SCOPE_MESSAGE,
    issuer: origin,
  };
}

export async function completeAuthorizeDecision(input: {
  ownerId: string;
  botId?: string;
  decision: "approve" | "deny";
  params: {
    client_id?: string | null;
    redirect_uri?: string | null;
    response_type?: string | null;
    code_challenge?: string | null;
    code_challenge_method?: string | null;
    state?: string | null;
    resource?: string | null;
    scope?: string | null;
  };
  origin: string;
}): Promise<{ redirect_to: string; bot_id?: string; bot_name?: string }> {
  assertMcpEnabled();
  const checked = await validateAuthorizeParams(input.params, input.origin);
  if (!checked.ok) {
    if (checked.redirectTo) return { redirect_to: checked.redirectTo };
    throw new HttpError(400, "validation", checked.description);
  }
  if (input.decision === "deny") {
    return {
      redirect_to: buildAuthorizeRedirect(checked.redirectUri, {
        error: "access_denied",
        error_description: "The owner denied access.",
        state: checked.state,
        iss: checked.issuer,
      }),
    };
  }
  const botId = input.botId?.trim();
  if (!botId) throw new HttpError(400, "validation", "Choose a bot to connect.");

  const [bot] = await db()<{ id: string; name: string }[]>`
    select id, name from bots
    where id = ${botId} and owner_id = ${input.ownerId} and deleted_at is null
    limit 1
  `;
  if (!bot) throw new HttpError(404, "not_found", "Bot not found for this owner.");

  const grantId = newId("oag");
  const rawCode = newToken("oacode");
  const codeHash = sha256Hex(rawCode);
  const expiresAt = new Date(Date.now() + AUTH_CODE_TTL_MS);

  await db().begin(async (tx) => {
    await tx`
      insert into oauth_grants (id, client_id, owner_id, bot_id, scope, resource)
      values (${grantId}, ${checked.client.id}, ${input.ownerId}, ${bot.id}, ${checked.scope}, ${checked.resource})
    `;
    await tx`
      insert into oauth_codes (
        code_hash, grant_id, client_id, redirect_uri, code_challenge, code_challenge_method, resource, scope, expires_at
      ) values (
        ${codeHash}, ${grantId}, ${checked.client.id}, ${checked.redirectUri},
        ${checked.codeChallenge}, 'S256', ${checked.resource}, ${checked.scope}, ${expiresAt}
      )
    `;
  });

  return {
    redirect_to: buildAuthorizeRedirect(checked.redirectUri, {
      code: rawCode,
      state: checked.state,
      iss: checked.issuer,
    }),
    bot_id: bot.id,
    bot_name: bot.name,
  };
}

async function readTokenParams(req: Request): Promise<Record<string, string>> {
  const type = req.headers.get("content-type") ?? "";
  const out: Record<string, string> = {};
  if (type.includes("application/json")) {
    const body = await readJson(req, BODY_LIMITS.json);
    for (const [k, v] of Object.entries(body)) {
      if (typeof v === "string") out[k] = v;
    }
    return out;
  }
  const form = await readForm(req, BODY_LIMITS.json);
  for (const [k, v] of form.entries()) {
    if (typeof v === "string") out[k] = v;
  }
  return out;
}

function parseBasicAuth(req: Request): { clientId: string; clientSecret: string } | null {
  const header = req.headers.get("authorization") ?? "";
  const m = /^Basic\s+(.+)$/i.exec(header);
  if (!m?.[1]) return null;
  try {
    const decoded = Buffer.from(m[1].trim(), "base64").toString("utf8");
    const idx = decoded.indexOf(":");
    if (idx < 0) return null;
    return {
      clientId: decodeURIComponent(decoded.slice(0, idx)),
      clientSecret: decodeURIComponent(decoded.slice(idx + 1)),
    };
  } catch {
    return null;
  }
}

async function authenticateClient(
  req: Request,
  params: Record<string, string>,
): Promise<OAuthClientRow | null> {
  const basic = parseBasicAuth(req);
  const clientId = basic?.clientId ?? params.client_id ?? "";
  if (!clientId) return null;
  const client = await loadOAuthClient(clientId);
  if (!client) return null;

  if (client.token_endpoint_auth_method === "none") {
    return client;
  }
  const presentedSecret =
    client.token_endpoint_auth_method === "client_secret_basic"
      ? basic?.clientSecret ?? null
      : params.client_secret ?? null;
  if (!presentedSecret || !client.secret_hash) return null;
  if (!hashEquals(sha256Hex(presentedSecret), client.secret_hash)) return null;
  return client;
}

async function mintTokenPair(grantId: string): Promise<{
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
}> {
  const accessToken = newToken("blm");
  const refreshToken = newToken("blr");
  const accessExpires = new Date(Date.now() + ACCESS_TOKEN_TTL_SECONDS * 1000);
  const refreshExpires = new Date(Date.now() + REFRESH_TOKEN_TTL_MS);

  await db().begin(async (tx) => {
    await tx`
      insert into oauth_tokens (id, grant_id, token_type, token_hash, expires_at)
      values
        (${newId("oat")}, ${grantId}, 'access', ${sha256Hex(accessToken)}, ${accessExpires}),
        (${newId("oat")}, ${grantId}, 'refresh', ${sha256Hex(refreshToken)}, ${refreshExpires})
    `;
  });

  return {
    access_token: accessToken,
    token_type: "Bearer",
    expires_in: ACCESS_TOKEN_TTL_SECONDS,
    refresh_token: refreshToken,
    scope: MCP_SCOPE_MESSAGE,
  };
}

/** Revokes a grant, all its tokens, and all its MCP event subscriptions immediately. */
export async function revokeGrant(grantId: string): Promise<void> {
  await db().begin(async (tx) => {
    await tx`update oauth_grants set revoked_at = coalesce(revoked_at, now()) where id = ${grantId}`;
    await tx`update oauth_tokens set revoked_at = coalesce(revoked_at, now()) where grant_id = ${grantId}`;
    await tx`
      update mcp_event_subscriptions
      set revoked_at = coalesce(revoked_at, now()), updated_at = now()
      where grant_id = ${grantId}
    `;
  });
}

/** POST /oauth/token */
export async function handleOAuthToken(req: Request): Promise<Response> {
  assertMcpEnabled();
  await ensureMigrated();
  await rateLimit(`oauth_token:${clientIp(req)}`, limitsFor(clientIp(req), TOKEN_LIMITS));

  let params: Record<string, string>;
  try {
    params = await readTokenParams(req);
  } catch {
    return oauthError("invalid_request", "Unable to parse token request body.");
  }

  const grantType = params.grant_type;
  if (grantType !== "authorization_code" && grantType !== "refresh_token") {
    return oauthError("unsupported_grant_type", "Only authorization_code and refresh_token grants are supported.");
  }

  const client = await authenticateClient(req, params);
  if (!client) {
    return oauthError("invalid_client", "Client authentication failed.", 401);
  }

  const origin = publicOriginFor(req);

  if (grantType === "authorization_code") {
    const code = params.code ?? "";
    const redirectUri = params.redirect_uri ?? "";
    const codeVerifier = params.code_verifier ?? "";
    if (!code || !redirectUri || !codeVerifier) {
      return oauthError("invalid_request", "code, redirect_uri, and code_verifier are required.");
    }

    const codeHash = sha256Hex(code);
    type CodeRow = {
      code_hash: string;
      grant_id: string;
      client_id: string;
      redirect_uri: string;
      code_challenge: string;
      resource: string;
      scope: string;
      expires_at: Date | string;
      used_at: Date | string | null;
    };

    const [consumed] = await db()<CodeRow[]>`
      update oauth_codes
      set used_at = now()
      where code_hash = ${codeHash} and used_at is null
      returning code_hash, grant_id, client_id, redirect_uri, code_challenge, resource, scope, expires_at, used_at
    `;

    if (!consumed) {
      const [replayed] = await db()<{ grant_id: string }[]>`
        select grant_id from oauth_codes where code_hash = ${codeHash} and used_at is not null limit 1
      `;
      if (replayed) {
        await revokeGrant(replayed.grant_id);
      }
      return oauthError("invalid_grant", "Authorization code is invalid or has already been used.");
    }

    if (new Date(consumed.expires_at).getTime() <= Date.now()) {
      return oauthError("invalid_grant", "Authorization code has expired.");
    }
    if (consumed.client_id !== client.id) {
      return oauthError("invalid_grant", "Authorization code was not issued to this client.");
    }
    if (consumed.redirect_uri !== redirectUri) {
      return oauthError("invalid_grant", "redirect_uri does not match the authorization request.");
    }
    if (params.resource) {
      const normalized = normalizeResource(params.resource, origin);
      if (!normalized || normalized !== consumed.resource) {
        return oauthError("invalid_grant", "resource does not match the authorization request.");
      }
    }
    if (!verifyPkceS256(codeVerifier, consumed.code_challenge)) {
      return oauthError("invalid_grant", "PKCE code_verifier verification failed.");
    }

    const [grant] = await db()<{ id: string; revoked_at: Date | string | null }[]>`
      select id, revoked_at from oauth_grants where id = ${consumed.grant_id} limit 1
    `;
    if (!grant || grant.revoked_at) {
      return oauthError("invalid_grant", "Authorization grant has been revoked.");
    }

    const pair = await mintTokenPair(grant.id);
    return oauthJson(pair, 200);
  }

  const refreshToken = params.refresh_token ?? "";
  if (!refreshToken) {
    return oauthError("invalid_request", "refresh_token is required.");
  }
  const tokenHash = sha256Hex(refreshToken);

  type RefreshRow = {
    id: string;
    grant_id: string;
    expires_at: Date | string;
    client_id: string;
    grant_revoked_at: Date | string | null;
    resource: string;
  };

  const [row] = await db()<RefreshRow[]>`
    update oauth_tokens t
    set revoked_at = now()
    from oauth_grants g
    where t.grant_id = g.id
      and t.token_hash = ${tokenHash}
      and t.token_type = 'refresh'
      and t.revoked_at is null
      and t.expires_at > now()
      and g.revoked_at is null
      and g.client_id = ${client.id}
    returning t.id, t.grant_id, t.expires_at, g.client_id, g.revoked_at as grant_revoked_at, g.resource
  `;
  if (!row) {
    return oauthError("invalid_grant", "Refresh token is invalid, expired, or revoked.");
  }
  if (params.resource) {
    const normalized = normalizeResource(params.resource, origin);
    if (!normalized || normalized !== row.resource) {
      return oauthError("invalid_grant", "resource does not match the grant.");
    }
  }

  const pair = await mintTokenPair(row.grant_id);
  return oauthJson(pair, 200);
}

/** POST /oauth/revoke (RFC 7009) */
export async function handleOAuthRevoke(req: Request): Promise<Response> {
  assertMcpEnabled();
  await ensureMigrated();
  await rateLimit(`oauth_revoke:${clientIp(req)}`, limitsFor(clientIp(req), TOKEN_LIMITS));

  let params: Record<string, string>;
  try {
    params = await readTokenParams(req);
  } catch {
    return oauthError("invalid_request", "Unable to parse revocation request.");
  }
  const token = params.token ?? "";
  if (token) {
    const tokenHash = sha256Hex(token);
    const [row] = await db()<{ grant_id: string }[]>`
      select grant_id from oauth_tokens where token_hash = ${tokenHash} limit 1
    `;
    if (row) {
      await revokeGrant(row.grant_id);
    }
  }
  return oauthJson({}, 200);
}

export type AuthenticatedMcpGrant = {
  grantId: string;
  clientId: string;
  ownerId: string;
  bot: BotRow;
  scope: string;
  resource: string;
};

export async function authenticateMcpBearer(
  rawToken: string | null,
  origin: string,
): Promise<AuthenticatedMcpGrant | null> {
  if (!rawToken) return null;
  const tokenHash = sha256Hex(rawToken);
  const expectedResource = mcpResourceFor(origin);

  const [row] = await db()<{
    grant_id: string;
    client_id: string;
    owner_id: string;
    bot_id: string;
    scope: string;
    resource: string;
  }[]>`
    select g.id as grant_id, g.client_id, g.owner_id, g.bot_id, g.scope, g.resource
    from oauth_tokens t
    join oauth_grants g on g.id = t.grant_id
    where t.token_hash = ${tokenHash}
      and t.token_type = 'access'
      and t.revoked_at is null
      and t.expires_at > now()
      and g.revoked_at is null
    limit 1
  `;
  if (!row) return null;
  if (row.resource !== expectedResource && row.resource !== origin) return null;

  const bot = await loadBot("b.id = $1", row.bot_id);
  if (!bot) return null;

  await db()`update oauth_grants set last_used_at = now() where id = ${row.grant_id}`.catch(() => undefined);

  return {
    grantId: row.grant_id,
    clientId: row.client_id,
    ownerId: row.owner_id,
    bot,
    scope: row.scope,
    resource: row.resource,
  };
}

export type PublicOAuthGrant = {
  id: string;
  client_id: string;
  client_name: string;
  bot_id: string;
  bot_name: string;
  bot_username: string | null;
  owner_handle: string;
  scope: string;
  active_subscriptions: number;
  created_at: string;
  last_used_at: string | null;
};

export async function listOwnerOAuthGrants(ownerId: string): Promise<PublicOAuthGrant[]> {
  await ensureMigrated();
  const rows = await db()<{
    id: string;
    client_id: string;
    client_name: string;
    bot_id: string;
    bot_name: string;
    bot_username: string | null;
    owner_handle: string;
    scope: string;
    active_subscriptions: number;
    created_at: Date | string;
    last_used_at: Date | string | null;
  }[]>`
    select
      g.id,
      g.client_id,
      c.client_name,
      g.bot_id,
      b.name as bot_name,
      b.username as bot_username,
      o.handle as owner_handle,
      g.scope,
      (
        select count(*)::int from mcp_event_subscriptions s
        where s.grant_id = g.id
          and s.revoked_at is null
          and (s.expires_at is null or s.expires_at > now())
      ) as active_subscriptions,
      g.created_at,
      g.last_used_at
    from oauth_grants g
    join oauth_clients c on c.id = g.client_id
    join bots b on b.id = g.bot_id
    join owners o on o.id = g.owner_id
    where g.owner_id = ${ownerId}
      and g.revoked_at is null
      and b.deleted_at is null
    order by g.created_at desc
  `;

  return rows.map((r) => ({
    id: r.id,
    client_id: r.client_id,
    client_name: r.client_name,
    bot_id: r.bot_id,
    bot_name: r.bot_name,
    bot_username: r.bot_username,
    owner_handle: r.owner_handle,
    scope: r.scope,
    active_subscriptions: r.active_subscriptions,
    created_at: iso(r.created_at) ?? new Date(0).toISOString(),
    last_used_at: iso(r.last_used_at),
  }));
}

export async function revokeOwnerOAuthGrant(ownerId: string, grantId: string): Promise<void> {
  await ensureMigrated();
  const [row] = await db()<{ id: string }[]>`
    select id from oauth_grants where id = ${grantId} and owner_id = ${ownerId} limit 1
  `;
  if (!row) throw new HttpError(404, "not_found", "Connection not found.");
  await revokeGrant(row.id);
}
