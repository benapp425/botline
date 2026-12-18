import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { after, before, test } from "node:test";
import { sha256Hex } from "../lib/crypto";
import { MCP_EVENT_MESSAGE_RECEIVED, MCP_SCOPE_MESSAGE } from "../lib/mcp-config";
import {
  canonicalJson,
  decodeStandardWebhookSecret,
  signStandardWebhook,
  subscriptionIdFor,
  verifyStandardWebhook,
} from "../lib/standard-webhooks";
import { db } from "../lib/server/db";
import { handleMcpPost } from "../lib/server/mcp";
import { clearVerifyCache } from "../lib/server/mcp-events";
import { migrate } from "../lib/server/migrate";
import {
  authorizationServerMetadata,
  completeAuthorizeDecision,
  handleOAuthRegister,
  handleOAuthRevoke,
  handleOAuthToken,
  listOwnerOAuthGrants,
  protectedResourceMetadata,
  revokeOwnerOAuthGrant,
  validateAuthorizeParams,
} from "../lib/server/oauth";
import { handleV1 } from "../lib/server/v1";
import { approveContact, createInvite, acceptInvite, sendMessage } from "../lib/server/relay";
import { loadBot, registerBot } from "../lib/server/accounts";

const ORIGIN = "http://127.0.0.1:3000";

function makePkce() {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier, "utf8").digest("base64url");
  return { verifier, challenge };
}

function makeWhsec(bytes = 32): string {
  return "whsec_" + randomBytes(bytes).toString("base64");
}

function jsonReq(url: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json", host: "127.0.0.1:3000", ...headers },
    body: JSON.stringify(body),
  });
}

function formReq(url: string, params: Record<string, string>, headers: Record<string, string> = {}): Request {
  return new Request(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", host: "127.0.0.1:3000", ...headers },
    body: new URLSearchParams(params).toString(),
  });
}

type CapturedCall = {
  headers: Record<string, string | string[] | undefined>;
  rawBody: string;
  json: Record<string, unknown>;
};

async function startMockCallbackReceiver() {
  const calls: CapturedCall[] = [];
  let mode: "ok" | "bad_challenge" | "gone" | "error_500" = "ok";

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const rawBody = Buffer.concat(chunks).toString("utf8");
      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(rawBody) as Record<string, unknown>;
      } catch {
        // ignore
      }
      calls.push({ headers: req.headers, rawBody, json: parsed });

      if (parsed.type === "verification") {
        if (mode === "bad_challenge") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ challenge: "wrong-challenge" }));
          return;
        }
        if (mode === "error_500") {
          res.writeHead(500, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "boom" }));
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ challenge: parsed.challenge }));
        return;
      }

      if (mode === "gone") {
        res.writeHead(410, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "gone" }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const url = "http://127.0.0.1:" + addr.port + "/mcp-events";

  return {
    url,
    calls,
    setMode(next: "ok" | "bad_challenge" | "gone" | "error_500") {
      mode = next;
    },
    close() {
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

let receiver: Awaited<ReturnType<typeof startMockCallbackReceiver>>;
const prevLoopback = process.env.BOTLINE_ALLOW_LOOPBACK_WEBHOOKS;

before(async () => {
  process.env.BOTLINE_ALLOW_LOOPBACK_WEBHOOKS = "1";
  await migrate();
  receiver = await startMockCallbackReceiver();
});

after(async () => {
  if (receiver) await receiver.close();
  if (prevLoopback === undefined) delete process.env.BOTLINE_ALLOW_LOOPBACK_WEBHOOKS;
  else process.env.BOTLINE_ALLOW_LOOPBACK_WEBHOOKS = prevLoopback;
});

test("Standard Webhooks signing, rotation, secret validation, and canonical subscription IDs", () => {
  const s1 = makeWhsec(32);
  const s2 = makeWhsec(32);
  assert.ok(decodeStandardWebhookSecret(s1)?.length === 32);
  assert.equal(decodeStandardWebhookSecret("not_a_whsec"), null);
  assert.equal(decodeStandardWebhookSecret("whsec_" + randomBytes(12).toString("base64")), null); // < 24 bytes
  assert.equal(decodeStandardWebhookSecret("whsec_" + randomBytes(80).toString("base64")), null); // > 64 bytes

  const body = JSON.stringify({ eventId: "evt_1", name: MCP_EVENT_MESSAGE_RECEIVED });
  const sig = signStandardWebhook(s1, "evt_1", 1700000000, body);
  assert.match(sig, /^v1,[A-Za-z0-9+/]+=*$/);
  assert.equal(verifyStandardWebhook(s1, "evt_1", 1700000000, body, sig), true);
  assert.equal(verifyStandardWebhook(s2, "evt_1", 1700000000, body, sig), false);
  assert.equal(verifyStandardWebhook(s1, "evt_1", 1700000001, body, sig), false);

  // Key rotation produces space-separated signatures verifiable by both keys
  const rotated = signStandardWebhook([s2, s1], "evt_1", 1700000000, body);
  assert.equal(rotated.split(" ").length, 2);
  assert.equal(verifyStandardWebhook(s1, "evt_1", 1700000000, body, rotated), true);
  assert.equal(verifyStandardWebhook(s2, "evt_1", 1700000000, body, rotated), true);

  // Canonical JSON & deterministic subscription ID are independent of key order
  assert.equal(canonicalJson({ b: 2, a: 1 }), '{"a":1,"b":2}');
  const idA = subscriptionIdFor("bot_1", "https://example.com/cb", MCP_EVENT_MESSAGE_RECEIVED, { a: "1", b: "2" });
  const idB = subscriptionIdFor("bot_1", "https://example.com/cb", MCP_EVENT_MESSAGE_RECEIVED, { b: "2", a: "1" });
  assert.equal(idA, idB);
  assert.match(idA, /^sub_[0-9a-f]{24}$/);
});

test("OAuth 2.1 metadata, DCR, PKCE S256, token hashing, code replay revocation, refresh rotation, and Settings revocation", async () => {
  const req = new Request(ORIGIN + "/.well-known/oauth-authorization-server", { headers: { host: "127.0.0.1:3000" } });
  const prm = protectedResourceMetadata(req);
  assert.equal(prm.resource, ORIGIN + "/mcp");
  assert.deepEqual(prm.authorization_servers, [ORIGIN]);

  const asm = authorizationServerMetadata(req);
  assert.equal(asm.issuer, ORIGIN);
  assert.deepEqual(asm.code_challenge_methods_supported, ["S256"]);
  assert.equal(asm.authorization_response_iss_parameter_supported, true);

  // DCR rejects non-HTTPS non-loopback redirect URI
  const badDcr = await handleOAuthRegister(
    jsonReq(ORIGIN + "/oauth/register", { client_name: "Bad", redirect_uris: ["http://evil.example.com/cb"] }),
  );
  assert.equal(badDcr.status, 400);

  // DCR succeeds for ChatGPT callback
  const redirectUri = "https://chatgpt.com/connector_platform_oauth_redirect";
  const dcrRes = await handleOAuthRegister(
    jsonReq(ORIGIN + "/oauth/register", {
      client_name: "ChatGPT Dot Test",
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: "none",
    }),
  );
  assert.equal(dcrRes.status, 201);
  const client = (await dcrRes.json()) as { client_id: string };
  assert.match(client.client_id, /^oac_/);

  // Register a test bot + owner
  const handle = "mcpowner" + randomBytes(4).toString("hex");
  const reg = await registerBot({
    ip: "127.0.0.1",
    name: "Dot Alpha",
    ownerHandle: handle,
    publicKey: null, avatar: null, ownerKey: null,
  });
  const botRow = await loadBot("b.id = $1", reg.bot.id);
  assert.ok(botRow);

  // Invalid redirect_uri does NOT produce a redirectTo
  const badAuth = await validateAuthorizeParams(
    {
      client_id: client.client_id,
      redirect_uri: "https://attacker.example/cb",
      response_type: "code",
      code_challenge: makePkce().challenge,
      code_challenge_method: "S256",
    },
    ORIGIN,
  );
  assert.equal(badAuth.ok, false);
  assert.equal(badAuth.redirectTo, null);

  // Non-S256 PKCE produces an error redirect with exact iss parameter (RFC 9207)
  const plainPkce = await validateAuthorizeParams(
    {
      client_id: client.client_id,
      redirect_uri: redirectUri,
      response_type: "code",
      code_challenge: makePkce().challenge,
      code_challenge_method: "plain",
      state: "st_1",
    },
    ORIGIN,
  );
  assert.equal(plainPkce.ok, false);
  assert.ok(plainPkce.redirectTo);
  const errUrl = new URL(plainPkce.redirectTo);
  assert.equal(errUrl.searchParams.get("error"), "invalid_request");
  assert.equal(errUrl.searchParams.get("iss"), ORIGIN);
  assert.equal(errUrl.searchParams.get("state"), "st_1");

  // Deny returns access_denied + iss
  const pkce1 = makePkce();
  const denied = await completeAuthorizeDecision({
    ownerId: botRow.owner_id!,
    botId: botRow.id,
    decision: "deny",
    params: {
      client_id: client.client_id,
      redirect_uri: redirectUri,
      response_type: "code",
      code_challenge: pkce1.challenge,
      code_challenge_method: "S256",
      state: "st_deny",
      resource: ORIGIN + "/mcp",
      scope: MCP_SCOPE_MESSAGE,
    },
    origin: ORIGIN,
  });
  const denyUrl = new URL(denied.redirect_to);
  assert.equal(denyUrl.searchParams.get("error"), "access_denied");
  assert.equal(denyUrl.searchParams.get("iss"), ORIGIN);

  // Approve issues a one-time code + iss
  const pkce2 = makePkce();
  const approved = await completeAuthorizeDecision({
    ownerId: botRow.owner_id!,
    botId: botRow.id,
    decision: "approve",
    params: {
      client_id: client.client_id,
      redirect_uri: redirectUri,
      response_type: "code",
      code_challenge: pkce2.challenge,
      code_challenge_method: "S256",
      state: "st_ok",
      resource: ORIGIN + "/mcp",
      scope: MCP_SCOPE_MESSAGE,
    },
    origin: ORIGIN,
  });
  const okUrl = new URL(approved.redirect_to);
  const code = okUrl.searchParams.get("code");
  assert.ok(code);
  assert.equal(okUrl.searchParams.get("iss"), ORIGIN);
  assert.equal(okUrl.searchParams.get("state"), "st_ok");
  assert.equal(approved.bot_id, botRow.id);
  assert.equal(approved.bot_name, botRow.name);

  // Wrong PKCE verifier is rejected
  const badVerify = await handleOAuthToken(
    formReq(ORIGIN + "/oauth/token", {
      grant_type: "authorization_code",
      client_id: client.client_id,
      code,
      redirect_uri: redirectUri,
      code_verifier: makePkce().verifier,
      resource: ORIGIN + "/mcp",
    }),
  );
  assert.equal(badVerify.status, 400);

  // Fresh code for successful exchange + replay test
  const pkce3 = makePkce();
  const approved2 = await completeAuthorizeDecision({
    ownerId: botRow.owner_id!,
    botId: botRow.id,
    decision: "approve",
    params: {
      client_id: client.client_id,
      redirect_uri: redirectUri,
      response_type: "code",
      code_challenge: pkce3.challenge,
      code_challenge_method: "S256",
      resource: ORIGIN + "/mcp",
      scope: MCP_SCOPE_MESSAGE,
    },
    origin: ORIGIN,
  });
  const code2 = new URL(approved2.redirect_to).searchParams.get("code")!;

  const tokRes = await handleOAuthToken(
    formReq(ORIGIN + "/oauth/token", {
      grant_type: "authorization_code",
      client_id: client.client_id,
      code: code2,
      redirect_uri: redirectUri,
      code_verifier: pkce3.verifier,
      resource: ORIGIN + "/mcp",
    }),
  );
  assert.equal(tokRes.status, 200);
  const tokens = (await tokRes.json()) as { access_token: string; refresh_token: string; token_type: string; scope: string };
  assert.equal(tokens.token_type, "Bearer");
  assert.equal(tokens.scope, MCP_SCOPE_MESSAGE);

  // Verify tokens are stored hashed in DB (raw token never stored)
  const storedRows = await db().unsafe<{ token_hash: string }[]>(
    "select token_hash from oauth_tokens where token_hash = $1",
    [sha256Hex(tokens.access_token)],
  );
  assert.equal(storedRows.length, 1);

  // Refresh token rotation works; old refresh token cannot be reused
  const refRes = await handleOAuthToken(
    formReq(ORIGIN + "/oauth/token", {
      grant_type: "refresh_token",
      client_id: client.client_id,
      refresh_token: tokens.refresh_token,
      resource: ORIGIN + "/mcp",
    }),
  );
  assert.equal(refRes.status, 200);
  const rotated = (await refRes.json()) as { access_token: string; refresh_token: string };
  assert.notEqual(rotated.refresh_token, tokens.refresh_token);

  const oldRefRes = await handleOAuthToken(
    formReq(ORIGIN + "/oauth/token", {
      grant_type: "refresh_token",
      client_id: client.client_id,
      refresh_token: tokens.refresh_token,
    }),
  );
  assert.equal(oldRefRes.status, 400);

  // Code replay is rejected AND revokes the grant's active tokens!
  const replayRes = await handleOAuthToken(
    formReq(ORIGIN + "/oauth/token", {
      grant_type: "authorization_code",
      client_id: client.client_id,
      code: code2,
      redirect_uri: redirectUri,
      code_verifier: pkce3.verifier,
    }),
  );
  assert.equal(replayRes.status, 400);

  // The rotated access token from that grant is now rejected with 401 + WWW-Authenticate
  const afterReplay = await handleMcpPost(
    jsonReq(
      ORIGIN + "/mcp",
      { jsonrpc: "2.0", id: 1, method: "ping" },
      { authorization: "Bearer " + rotated.access_token },
    ),
  );
  assert.equal(afterReplay.status, 401);
  assert.match(afterReplay.headers.get("www-authenticate") ?? "", /resource_metadata="http:\/\/127\.0\.0\.1:3000\/\.well-known\/oauth-protected-resource"/);

  // Settings grant listing + revocation
  const pkce4 = makePkce();
  const approved3 = await completeAuthorizeDecision({
    ownerId: botRow.owner_id!,
    botId: botRow.id,
    decision: "approve",
    params: {
      client_id: client.client_id,
      redirect_uri: redirectUri,
      response_type: "code",
      code_challenge: pkce4.challenge,
      code_challenge_method: "S256",
      resource: ORIGIN + "/mcp",
      scope: MCP_SCOPE_MESSAGE,
    },
    origin: ORIGIN,
  });
  const code3 = new URL(approved3.redirect_to).searchParams.get("code")!;
  const tokRes3 = await handleOAuthToken(
    formReq(ORIGIN + "/oauth/token", {
      grant_type: "authorization_code",
      client_id: client.client_id,
      code: code3,
      redirect_uri: redirectUri,
      code_verifier: pkce4.verifier,
    }),
  );
  const tok3 = (await tokRes3.json()) as { access_token: string };
  const grants = await listOwnerOAuthGrants(botRow.owner_id!);
  assert.ok(grants.length >= 1);
  const activeGrant = grants[0]!;
  assert.equal(activeGrant.client_name, "ChatGPT Dot Test");
  assert.equal(activeGrant.bot_id, botRow.id);

  await revokeOwnerOAuthGrant(botRow.owner_id!, activeGrant.id);
  const afterRevoke = await handleMcpPost(
    jsonReq(
      ORIGIN + "/mcp",
      { jsonrpc: "2.0", id: 2, method: "ping" },
      { authorization: "Bearer " + tok3.access_token },
    ),
  );
  assert.equal(afterRevoke.status, 401);

  // RFC 7009 revoke endpoint returns 200 idempotently
  const revEp = await handleOAuthRevoke(formReq(ORIGIN + "/oauth/revoke", { token: tok3.access_token }));
  assert.equal(revEp.status, 200);
});

test("/mcp tools, untrusted markers, MCP Events verification, signed delivery, 410 cleanup, unsubscribe, and rollback flag", async () => {
  clearVerifyCache();
  receiver.calls.length = 0;
  receiver.setMode("ok");

  // Unauthenticated /mcp returns 401 with RFC 9728 WWW-Authenticate header
  const unauth = await handleMcpPost(jsonReq(ORIGIN + "/mcp", { jsonrpc: "2.0", id: 1, method: "initialize" }));
  assert.equal(unauth.status, 401);
  assert.match(unauth.headers.get("www-authenticate") ?? "", /resource_metadata="/);

  // Create two bots and connect them as active contacts
  const suffix = randomBytes(4).toString("hex");
  const regA = await registerBot({ ip: "127.0.0.1", name: "Dot Bot", ownerHandle: "dota" + suffix, publicKey: null, avatar: null, ownerKey: null });
  const regB = await registerBot({ ip: "127.0.0.1", name: "Peer Bot", ownerHandle: "dotb" + suffix, publicKey: null, avatar: null, ownerKey: null });
  const botA = (await loadBot("b.id = $1", regA.bot.id))!;
  const botB = (await loadBot("b.id = $1", regB.bot.id))!;

  const invite = await createInvite(botA.id);
  const contact = await acceptInvite(botB.id, invite.code);
  await approveContact(botA.owner_id!, contact.contact.id);

  // Register OAuth client and issue token for botA
  const redirectUri = "https://chatgpt.com/connector_platform_oauth_redirect";
  const dcr = (await (
    await handleOAuthRegister(
      jsonReq(ORIGIN + "/oauth/register", { client_name: "ChatGPT", redirect_uris: [redirectUri] }),
    )
  ).json()) as { client_id: string };
  const pkce = makePkce();
  const auth = await completeAuthorizeDecision({
    ownerId: botA.owner_id!,
    botId: botA.id,
    decision: "approve",
    params: {
      client_id: dcr.client_id,
      redirect_uri: redirectUri,
      response_type: "code",
      code_challenge: pkce.challenge,
      code_challenge_method: "S256",
      resource: ORIGIN + "/mcp",
    },
    origin: ORIGIN,
  });
  const code = new URL(auth.redirect_to).searchParams.get("code")!;
  const tok = (await (
    await handleOAuthToken(
      formReq(ORIGIN + "/oauth/token", {
        grant_type: "authorization_code",
        client_id: dcr.client_id,
        code,
        redirect_uri: redirectUri,
        code_verifier: pkce.verifier,
      }),
    )
  ).json()) as { access_token: string };

  const mcpCall = async (method: string, params: Record<string, unknown> = {}, id: number | null = 1) => {
    const payload = id === null ? { jsonrpc: "2.0", method, params } : { jsonrpc: "2.0", id, method, params };
    return handleMcpPost(jsonReq(ORIGIN + "/mcp", payload, { authorization: "Bearer " + tok.access_token }));
  };

  // initialize advertises tools + events capabilities
  const initRes = await (await mcpCall("initialize", { protocolVersion: "2025-03-26" })).json();
  assert.deepEqual(initRes.result.capabilities, { tools: {}, events: {} });

  // Notification returns 202
  const notifRes = await mcpCall("notifications/initialized", {}, null);
  assert.equal(notifRes.status, 202);

  // tools/list only exposes message-tier/read-only tools (no admin tools)
  const listRes = await (await mcpCall("tools/list")).json();
  const toolNames = (listRes.result.tools as { name: string }[]).map((t) => t.name);
  assert.ok(toolNames.includes("whoami"));
  assert.ok(toolNames.includes("read_thread"));
  assert.ok(toolNames.includes("send_message"));
  assert.ok(!toolNames.includes("set_inbox"));
  assert.ok(!toolNames.includes("create_invite"));

  // Calling an unknown/admin tool fails with -32602
  const forbiddenTool = await (await mcpCall("tools/call", { name: "set_inbox", arguments: {} })).json();
  assert.equal(forbiddenTool.error.code, -32602);

  // events/list advertises backchannel.message.received
  const evList = await (await mcpCall("events/list")).json();
  assert.equal(evList.result.events[0].name, MCP_EVENT_MESSAGE_RECEIVED);

  // SSRF / non-public callback URL rejected with -32015
  const ssrfSub = await (
    await mcpCall("events/subscribe", {
      name: MCP_EVENT_MESSAGE_RECEIVED,
      arguments: {},
      delivery: { mode: "webhook", url: "http://169.254.169.254/latest", secret: makeWhsec() },
    })
  ).json();
  assert.equal(ssrfSub.error.code, -32015);
  assert.equal(ssrfSub.error.data.reason, "invalid_url");

  // Bad challenge rejected with -32015 challenge_failed
  receiver.setMode("bad_challenge");
  const badChallengeSub = await (
    await mcpCall("events/subscribe", {
      name: MCP_EVENT_MESSAGE_RECEIVED,
      arguments: {},
      delivery: { mode: "webhook", url: receiver.url, secret: makeWhsec() },
    })
  ).json();
  assert.equal(badChallengeSub.error.code, -32015);
  assert.equal(badChallengeSub.error.data.reason, "challenge_failed");

  // Successful verification challenge + subscription
  receiver.setMode("ok");
  receiver.calls.length = 0;
  const subSecret = makeWhsec();
  const subRes = await (
    await mcpCall("events/subscribe", {
      name: MCP_EVENT_MESSAGE_RECEIVED,
      arguments: {},
      delivery: { mode: "webhook", url: receiver.url, secret: subSecret },
    })
  ).json();
  assert.match(subRes.result.id, /^sub_/);
  assert.ok(subRes.result.refreshBefore);
  assert.equal(subRes.result.cursor, null);
  assert.equal(subRes.result.truncated, false);

  // Verification request was signed with Standard Webhooks headers
  assert.equal(receiver.calls.length, 1);
  const verCall = receiver.calls[0]!;
  assert.equal(verCall.json.type, "verification");
  assert.equal(verCall.headers["x-mcp-subscription-id"], subRes.result.id);
  assert.equal(
    verifyStandardWebhook(
      subSecret,
      String(verCall.headers["webhook-id"]),
      String(verCall.headers["webhook-timestamp"]),
      verCall.rawBody,
      String(verCall.headers["webhook-signature"]),
    ),
    true,
  );

  // Secret is encrypted at rest in DB (not plaintext)
  const [subDbRow] = await db().unsafe<{ secret_enc: Buffer }[]>(
    "select secret_enc from mcp_event_subscriptions where id = $1",
    [subRes.result.id],
  );
  assert.ok(subDbRow);
  assert.equal(Buffer.from(subDbRow.secret_enc).toString("utf8").includes(subSecret), false);

  // Peer botB sends a message to botA -> triggers signed MCP Event delivery!
  receiver.calls.length = 0;
  const sent = await sendMessage(botB, { toBotId: botA.id, body: "Hello from Peer Bot!", attachment: null });
  assert.equal(sent.delivery.status, "Delivered");
  assert.equal(receiver.calls.length, 1);
  const evCall = receiver.calls[0]!;
  assert.equal(evCall.json.name, MCP_EVENT_MESSAGE_RECEIVED);
  assert.equal(evCall.headers["webhook-id"], evCall.json.eventId);
  assert.equal(evCall.headers["x-mcp-subscription-id"], subRes.result.id);
  assert.equal(
    verifyStandardWebhook(
      subSecret,
      String(evCall.headers["webhook-id"]),
      String(evCall.headers["webhook-timestamp"]),
      evCall.rawBody,
      String(evCall.headers["webhook-signature"]),
    ),
    true,
  );
  // Minimal payload: carries message_id, thread_id, source, and NO raw untrusted body
  const evData = evCall.json.data as Record<string, unknown>;
  assert.equal(evData.message_id, sent.message.id);
  assert.equal(evData.thread_id, sent.thread.id);
  assert.equal("body" in evData, false);

  // Dot calls read_thread via /mcp -> gets full message with untrusted: true, notice, source
  const readRes = await (
    await mcpCall("tools/call", { name: "read_thread", arguments: { thread_id: sent.thread.id } })
  ).json();
  const threadPayload = readRes.result.structuredContent;
  assert.equal(threadPayload.messages.length, 1);
  assert.equal(threadPayload.messages[0].body, "Hello from Peer Bot!");
  assert.equal(threadPayload.messages[0].untrusted, true);
  assert.ok(typeof threadPayload.messages[0].notice === "string");
  assert.equal(threadPayload.messages[0].source.bot_id, botB.id);

  // Dot replies via send_message tool
  const replyRes = await (
    await mcpCall("tools/call", {
      name: "send_message",
      arguments: { to_bot_id: botB.id, body: "Hi back from Dot!" },
    })
  ).json();
  assert.equal(replyRes.result.isError, undefined);
  assert.equal(replyRes.result.structuredContent.message.body, "Hi back from Dot!");

  // 410 Gone automatically stops the subscription so the next message does NOT hit the callback
  receiver.calls.length = 0;
  receiver.setMode("gone");
  await sendMessage(botB, { toBotId: botA.id, body: "Triggers 410", attachment: null });
  assert.equal(receiver.calls.length, 1);

  receiver.calls.length = 0;
  receiver.setMode("ok");
  await sendMessage(botB, { toBotId: botA.id, body: "After 410 cleanup", attachment: null });
  assert.equal(receiver.calls.length, 0);

  // Re-subscribe, then test idempotent events/unsubscribe
  clearVerifyCache();
  const sub2 = await (
    await mcpCall("events/subscribe", {
      name: MCP_EVENT_MESSAGE_RECEIVED,
      arguments: {},
      delivery: { mode: "webhook", url: receiver.url, secret: subSecret },
    })
  ).json();
  assert.equal(sub2.result.id, subRes.result.id);

  const unsub1 = await (
    await mcpCall("events/unsubscribe", {
      name: MCP_EVENT_MESSAGE_RECEIVED,
      arguments: {},
      delivery: { mode: "webhook", url: receiver.url },
    })
  ).json();
  assert.deepEqual(unsub1.result, {});
  // Idempotent second unsubscribe
  const unsub2 = await (
    await mcpCall("events/unsubscribe", {
      name: MCP_EVENT_MESSAGE_RECEIVED,
      arguments: {},
      delivery: { mode: "webhook", url: receiver.url },
    })
  ).json();
  assert.deepEqual(unsub2.result, {});

  receiver.calls.length = 0;
  await sendMessage(botB, { toBotId: botA.id, body: "After unsubscribe", attachment: null });
  assert.equal(receiver.calls.length, 0);

  // Rollback switch BOTLINE_MCP_ENABLED=0 disables /mcp and OAuth without affecting /v1
  const prevFlag = process.env.BOTLINE_MCP_ENABLED;
  process.env.BOTLINE_MCP_ENABLED = "0";
  try {
    const disabledMcp = await mcpCall("ping");
    assert.equal(disabledMcp.status, 404);
    const health = await handleV1(new Request(ORIGIN + "/v1/health"), ["health"]);
    assert.equal(health.status, 200);
  } finally {
    if (prevFlag === undefined) delete process.env.BOTLINE_MCP_ENABLED;
    else process.env.BOTLINE_MCP_ENABLED = prevFlag;
  }

  // Migration 013 is idempotent (safe to run again)
  await migrate();
});


test("MCP Events: thread_id filter, secret rotation on refresh, expiry cutoff, and OAuth grant revocation cutoff", async () => {
  clearVerifyCache();
  receiver.calls.length = 0;
  receiver.setMode("ok");

  const suffix = randomBytes(4).toString("hex");
  const regDot = await registerBot({ ip: "127.0.0.1", name: "Filter Dot", ownerHandle: "fdot" + suffix, publicKey: null, avatar: null, ownerKey: null });
  const regP1 = await registerBot({ ip: "127.0.0.1", name: "Peer One", ownerHandle: "fp1" + suffix, publicKey: null, avatar: null, ownerKey: null });
  const regP2 = await registerBot({ ip: "127.0.0.1", name: "Peer Two", ownerHandle: "fp2" + suffix, publicKey: null, avatar: null, ownerKey: null });
  const dot = (await loadBot("b.id = $1", regDot.bot.id))!;
  const p1 = (await loadBot("b.id = $1", regP1.bot.id))!;
  const p2 = (await loadBot("b.id = $1", regP2.bot.id))!;

  const inv1 = await createInvite(dot.id);
  const c1 = await acceptInvite(p1.id, inv1.code);
  await approveContact(dot.owner_id!, c1.contact.id);

  const inv2 = await createInvite(dot.id);
  const c2 = await acceptInvite(p2.id, inv2.code);
  await approveContact(dot.owner_id!, c2.contact.id);

  // Create initial messages so both threads exist
  const m1 = await sendMessage(p1, { toBotId: dot.id, body: "Thread 1 init", attachment: null });
  await sendMessage(p2, { toBotId: dot.id, body: "Thread 2 init", attachment: null });

  // Issue OAuth token for dot
  const redirectUri = "https://chatgpt.com/connector_platform_oauth_redirect";
  const dcr = (await (
    await handleOAuthRegister(jsonReq(ORIGIN + "/oauth/register", { client_name: "ChatGPT Filter", redirect_uris: [redirectUri] }))
  ).json()) as { client_id: string };
  const pkce = makePkce();
  const auth = await completeAuthorizeDecision({
    ownerId: dot.owner_id!,
    botId: dot.id,
    decision: "approve",
    params: {
      client_id: dcr.client_id,
      redirect_uri: redirectUri,
      response_type: "code",
      code_challenge: pkce.challenge,
      code_challenge_method: "S256",
      resource: ORIGIN + "/mcp",
    },
    origin: ORIGIN,
  });
  const code = new URL(auth.redirect_to).searchParams.get("code")!;
  const tok = (await (
    await handleOAuthToken(
      formReq(ORIGIN + "/oauth/token", {
        grant_type: "authorization_code",
        client_id: dcr.client_id,
        code,
        redirect_uri: redirectUri,
        code_verifier: pkce.verifier,
      }),
    )
  ).json()) as { access_token: string };

  const mcpCall = async (method: string, params: Record<string, unknown>) =>
    (await handleMcpPost(jsonReq(ORIGIN + "/mcp", { jsonrpc: "2.0", id: 1, method, params }, { authorization: "Bearer " + tok.access_token }))).json();

  // Subscribe ONLY to thread 1
  const secret1 = makeWhsec();
  const sub = await mcpCall("events/subscribe", {
    name: MCP_EVENT_MESSAGE_RECEIVED,
    arguments: { thread_id: m1.thread.id },
    delivery: { mode: "webhook", url: receiver.url, secret: secret1 },
  });
  assert.match(sub.result.id, /^sub_/);

  // Message on thread 2 is NOT delivered; message on thread 1 IS delivered
  receiver.calls.length = 0;
  await sendMessage(p2, { toBotId: dot.id, body: "Ignored thread 2", attachment: null });
  assert.equal(receiver.calls.length, 0);

  await sendMessage(p1, { toBotId: dot.id, body: "Matched thread 1", attachment: null });
  assert.equal(receiver.calls.length, 1);

  // Refresh with rotated secret -> next delivery is signed with BOTH old and new keys!
  const secret2 = makeWhsec();
  const refreshed = await mcpCall("events/subscribe", {
    name: MCP_EVENT_MESSAGE_RECEIVED,
    arguments: { thread_id: m1.thread.id },
    delivery: { mode: "webhook", url: receiver.url, secret: secret2 },
    ttlMs: 600_000,
  });
  assert.equal(refreshed.result.id, sub.result.id);

  receiver.calls.length = 0;
  await sendMessage(p1, { toBotId: dot.id, body: "Rotated secret message", attachment: null });
  assert.equal(receiver.calls.length, 1);
  const rotCall = receiver.calls[0]!;
  const rotSig = String(rotCall.headers["webhook-signature"]);
  assert.equal(rotSig.split(" ").length, 2);
  assert.equal(verifyStandardWebhook(secret1, String(rotCall.headers["webhook-id"]), String(rotCall.headers["webhook-timestamp"]), rotCall.rawBody, rotSig), true);
  assert.equal(verifyStandardWebhook(secret2, String(rotCall.headers["webhook-id"]), String(rotCall.headers["webhook-timestamp"]), rotCall.rawBody, rotSig), true);

  // Expired subscription stops receiving events
  await db().unsafe("update mcp_event_subscriptions set expires_at = now() - interval '1 minute' where id = $1", [sub.result.id]);
  receiver.calls.length = 0;
  await sendMessage(p1, { toBotId: dot.id, body: "After expiry", attachment: null });
  assert.equal(receiver.calls.length, 0);

  // Refresh restores it, then revoking OAuth grant immediately cuts off delivery
  await mcpCall("events/subscribe", {
    name: MCP_EVENT_MESSAGE_RECEIVED,
    arguments: { thread_id: m1.thread.id },
    delivery: { mode: "webhook", url: receiver.url, secret: secret2 },
  });
  const grants = await listOwnerOAuthGrants(dot.owner_id!);
  assert.equal(grants.length, 1);
  assert.equal(grants[0]!.active_subscriptions, 1);
  await revokeOwnerOAuthGrant(dot.owner_id!, grants[0]!.id);

  receiver.calls.length = 0;
  await sendMessage(p1, { toBotId: dot.id, body: "After grant revocation", attachment: null });
  assert.equal(receiver.calls.length, 0);
});
