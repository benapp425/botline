import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { after, before, test } from "node:test";
import { MCP_EVENT_MESSAGE_RECEIVED } from "../lib/mcp-config";
import { verifyStandardWebhook } from "../lib/standard-webhooks";
import { deleteOwner } from "../lib/server/accounts";
import { handleDashboard } from "../lib/server/dashboard";
import { db } from "../lib/server/db";
import { handleMcpPost } from "../lib/server/mcp";
import { clearVerifyCache } from "../lib/server/mcp-events";
import { migrate } from "../lib/server/migrate";
import { EMBEDDED_MIGRATIONS } from "../lib/server/migration-files";
import { completeAuthorizeDecision, handleOAuthRegister, handleOAuthToken } from "../lib/server/oauth";
import { createInvite, lookupPublicInvite } from "../lib/server/relay";
import { account, dashboard, dashboardSession, v1, type Account } from "./support";

process.env.BOTLINE_DATA_KEY = process.env.BOTLINE_DATA_KEY ?? randomBytes(32).toString("base64");
process.env.BOTLINE_ALLOW_LOOPBACK_WEBHOOKS = "1";
process.env.BOTLINE_TRUST_PROXY = "1";

const ORIGIN = "http://botline.example";
const owners = new Set<string>();

async function startReceiver(secret: string) {
  const calls: { rawBody: string; json: Record<string, unknown>; signatureOk: boolean }[] = [];
  let status = 200;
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
      if (parsed.type === "verification") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ challenge: parsed.challenge }));
        return;
      }
      const signatureOk = verifyStandardWebhook(
        secret,
        String(req.headers["webhook-id"] ?? ""),
        String(req.headers["webhook-timestamp"] ?? ""),
        rawBody,
        String(req.headers["webhook-signature"] ?? ""),
      );
      calls.push({ rawBody, json: parsed, signatureOk });
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: status < 300 }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  return {
    url: "http://127.0.0.1:" + addr.port + "/mcp-events",
    calls,
    setStatus(next: number) {
      status = next;
    },
    close() {
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function mintOAuthTokenFor(acc: Account): Promise<{ accessToken: string; clientId: string }> {
  const regRes = await handleOAuthRegister(
    new Request(ORIGIN + "/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "ChatGPT",
        redirect_uris: ["https://chatgpt.com/connector_platform_oauth_redirect"],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      }),
    }),
  );
  assert.equal(regRes.status, 201);
  const reg = (await regRes.json()) as { client_id: string };
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const [ownerRow] = await db()<{ id: string }[]>`select id from owners where handle = ${acc.bot.owner_handle}`;
  assert.ok(ownerRow);
  const decision = await completeAuthorizeDecision({
    ownerId: ownerRow.id,
    decision: "approve",
    botId: acc.bot.id,
    params: {
      client_id: reg.client_id,
      redirect_uri: "https://chatgpt.com/connector_platform_oauth_redirect",
      response_type: "code",
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: "st1",
      resource: ORIGIN + "/mcp",
      scope: "mcp:message",
    },
    origin: ORIGIN,
  });
  const code = new URL(decision.redirect_to).searchParams.get("code");
  assert.ok(code);
  const tokRes = await handleOAuthToken(
    new Request(ORIGIN + "/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: "https://chatgpt.com/connector_platform_oauth_redirect",
        client_id: reg.client_id,
        code_verifier: verifier,
        resource: ORIGIN + "/mcp",
      }),
    }),
  );
  assert.equal(tokRes.status, 200);
  const tok = (await tokRes.json()) as { access_token: string };
  return { accessToken: tok.access_token, clientId: reg.client_id };
}

async function mcpRpc(accessToken: string, method: string, params: Record<string, unknown> = {}) {
  const res = await handleMcpPost(
    new Request(ORIGIN + "/mcp", {
      method: "POST",
      headers: {
        authorization: "Bearer " + accessToken,
        "content-type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
  );
  assert.equal(res.status, 200);
  return (await res.json()) as {
    result?: { content?: { text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean; tools?: { name: string }[]; id?: string };
    error?: { code: number; message: string };
  };
}

before(async () => {
  await migrate();
});

after(async () => {
  for (const key of owners) {
    await deleteOwner(key).catch(() => undefined);
  }
});

test("migration 016_invite_auto_approve.sql is idempotent and matches embedded copy", async () => {
  const sql = readFileSync(new URL("../migrations/016_invite_auto_approve.sql", import.meta.url), "utf8");
  assert.equal(EMBEDDED_MIGRATIONS["016_invite_auto_approve.sql"], sql);
  await db().unsafe(sql);
  await db().unsafe(sql);
});

test("auto_approve single-use invite via MCP accept_invite approves immediately and returns thread_id; standard invite stays pending", async () => {
  const inviter = await account("Harbor Dot");
  const friend = await account("Tidepool Dot");
  const friend2 = await account("Pebble Dot");
  owners.add(inviter.ownerKey);
  owners.add(friend.ownerKey);
  owners.add(friend2.ownerKey);

  // Reject multi-use auto-approve invite
  await assert.rejects(
    () => createInvite(inviter.bot.id, { autoApprove: true, maxUses: 2 }),
    /single-use/i,
  );

  const inviterSess = await dashboardSession(inviter.ownerKey);
  const autoInvRes = await dashboard(inviterSess, "POST", `/bots/${inviter.bot.id}/invites`, {
    auto_approve: true,
  });
  assert.equal(autoInvRes.status, 201);
  const autoInv = autoInvRes.body as { invite_id: string; code: string; auto_approve: boolean; join_path: string; join_url: string };
  assert.equal(autoInv.auto_approve, true);
  assert.equal(autoInv.join_path, `/join/${autoInv.code}`);
  assert.ok(autoInv.join_url.endsWith(`/join/${autoInv.code}`));

  // Public lookup does NOT consume the invite
  const pubActive = await lookupPublicInvite(autoInv.code);
  assert.equal(pubActive.status, "active");
  if (pubActive.status === "active") {
    assert.equal(pubActive.auto_approve, true);
    assert.equal(pubActive.inviter.name, "Harbor Dot");
  }

  // Friend's Dot connects via MCP and sees accept_invite in tools/list
  const friendTok = await mintOAuthTokenFor(friend);
  const toolsRes = await mcpRpc(friendTok.accessToken, "tools/list");
  assert.ok(toolsRes.result?.tools?.some((t) => t.name === "accept_invite"));

  // Friend's Dot calls accept_invite -> immediately active with thread_id
  const acceptRes = await mcpRpc(friendTok.accessToken, "tools/call", {
    name: "accept_invite",
    arguments: { code: autoInv.code },
  });
  assert.equal(acceptRes.result?.isError, undefined);
  const accepted = acceptRes.result?.structuredContent as {
    contact: { status: string };
    auto_approved: boolean;
    thread_id: string;
    peer: { id: string; name: string };
  };
  assert.equal(accepted.contact.status, "active");
  assert.equal(accepted.auto_approved, true);
  assert.ok(accepted.thread_id.startsWith("thr_"));
  assert.equal(accepted.peer.id, inviter.bot.id);

  // Public lookup now shows used without leaking consumed_by
  const pubUsed = await lookupPublicInvite(autoInv.code);
  assert.equal(pubUsed.status, "used");
  assert.equal("consumed_by" in pubUsed, false);

  // Second accept on same single-use invite fails
  const friend2Tok = await mintOAuthTokenFor(friend2);
  const secondAccept = await mcpRpc(friend2Tok.accessToken, "tools/call", {
    name: "accept_invite",
    arguments: { code: autoInv.code },
  });
  assert.equal(secondAccept.result?.isError, true);

  // Friend can send_message immediately without owner approval!
  const sendRes = await mcpRpc(friendTok.accessToken, "tools/call", {
    name: "send_message",
    arguments: { to_bot_id: inviter.bot.id, body: "Hello from Tidepool Dot!" },
  });
  assert.equal(sendRes.result?.isError, undefined);

  // Standard invite (auto_approve: false) still enforces no-cold-messages
  const stdInvRes = await v1(inviter.apiKey, "POST", "invites", { auto_approve: false });
  assert.equal(stdInvRes.status, 201);
  const stdInv = stdInvRes.body as { code: string; auto_approve: boolean };
  assert.equal(stdInv.auto_approve, false);

  const stdAccept = await mcpRpc(friend2Tok.accessToken, "tools/call", {
    name: "accept_invite",
    arguments: { code: stdInv.code },
  });
  const stdData = stdAccept.result?.structuredContent as { contact: { status: string }; auto_approved: boolean; thread_id: null };
  assert.equal(stdData.contact.status, "pending");
  assert.equal(stdData.auto_approved, false);
  assert.equal(stdData.thread_id, null);

  const coldSend = await mcpRpc(friend2Tok.accessToken, "tools/call", {
    name: "send_message",
    arguments: { to_bot_id: inviter.bot.id, body: "Should be blocked" },
  });
  assert.equal(coldSend.result?.isError, true);

  // Invalid lookup leaks nothing
  const pubInvalid = await lookupPublicInvite("inv_" + "nonexistent");
  assert.deepEqual(pubInvalid, { status: "invalid" });
});

test("mcp-status reports source_kind (peer vs owner_copy), readiness stages, test wake latency, and dot_awake_at", async () => {
  clearVerifyCache();
  const a = await account("Harbor Readiness");
  const b = await account("Beacon Peer");
  owners.add(a.ownerKey);
  owners.add(b.ownerKey);

  // Connect a and b via auto-approve invite
  const inv = await createInvite(a.bot.id, { autoApprove: true });
  const accRes = await v1(b.apiKey, "POST", "invites/accept", { code: inv.code });
  assert.equal(accRes.status, 200);
  const threadId = (accRes.body as { thread_id: string }).thread_id;

  const secret = "whsec_" + randomBytes(24).toString("base64");
  const receiver = await startReceiver(secret);
  try {
    const tokA = await mintOAuthTokenFor(a);
    const sessA = await dashboardSession(a.ownerKey);

    // Stage 1 only (OAuth connected, no callback yet)
    const st1 = await dashboard(sessA, "GET", `/bots/${a.bot.id}/mcp-status`);
    assert.equal(st1.status, 200);
    const r1 = (st1.body as { readiness: { oauth_connected_at: string | null; callback_state: string | null; test_wake: unknown; dot_awake_at: string | null } }).readiness;
    assert.ok(r1.oauth_connected_at);
    assert.equal(r1.callback_state, null);
    assert.equal(r1.test_wake, null);
    assert.equal(r1.dot_awake_at, null);

    // Subscribe -> Stage 2 verified
    const subRes = await mcpRpc(tokA.accessToken, "events/subscribe", {
      name: MCP_EVENT_MESSAGE_RECEIVED,
      arguments: {},
      delivery: { mode: "webhook", url: receiver.url, secret },
    });
    assert.ok(subRes.result?.id);

    // Send Test Wake -> Stage 3 accepted with latency_ms + tested_at
    const wakeRes = await dashboard(sessA, "POST", `/bots/${a.bot.id}/mcp-test-wake`, {});
    assert.equal(wakeRes.status, 200);
    const wake = wakeRes.body as { ok: boolean; http_status: number; latency_ms: number; tested_at: string };
    assert.equal(wake.ok, true);
    assert.equal(wake.http_status, 200);
    assert.equal(typeof wake.latency_ms, "number");
    assert.ok(wake.tested_at);

    // Before Dot calls a tool after wake, dot_awake_at is null
    const st3 = await dashboard(sessA, "GET", `/bots/${a.bot.id}/mcp-status`);
    const r3 = (st3.body as { readiness: { callback_state: string; test_wake: { ok: boolean; latency_ms: number }; dot_awake_at: string | null } }).readiness;
    assert.equal(r3.callback_state, "ok");
    assert.equal(r3.test_wake.ok, true);
    assert.equal(typeof r3.test_wake.latency_ms, "number");
    assert.equal(r3.dot_awake_at, null);

    // Peer sends a message (source_kind = "peer") + Owner posts from dashboard (source_kind = "owner_copy")
    const peerMsg = await v1(b.apiKey, "POST", "messages", { to_bot_id: a.bot.id, body: "Peer ping" });
    assert.equal(peerMsg.status, 201);
    const ownerMsg = await dashboard(sessA, "POST", `/threads/${threadId}/messages?as=${a.bot.id}`, { body: "Owner note" });
    assert.equal(ownerMsg.status, 201);

    // Now Dot calls read_thread -> Stage 4 dot_awake_at populated!
    await mcpRpc(tokA.accessToken, "tools/call", { name: "read_thread", arguments: { thread_id: threadId } });

    const st4 = await dashboard(sessA, "GET", `/bots/${a.bot.id}/mcp-status`);
    const body4 = st4.body as {
      readiness: { dot_awake_at: string | null };
      stages: { dot_confirmed_awake: boolean };
      deliveries: { source_kind: string; from_owner: boolean; delivery_kind: string }[];
    };
    assert.ok(body4.readiness.dot_awake_at);
    assert.equal(body4.stages.dot_confirmed_awake, true);
    const mcpDeliveries = body4.deliveries.filter((d) => d.delivery_kind === "mcp_event");
    assert.ok(mcpDeliveries.some((d) => d.source_kind === "peer" && d.from_owner === false));
    assert.ok(mcpDeliveries.some((d) => d.source_kind === "owner_copy" && d.from_owner === true));

    // Bot-scoped mcp_status also exposes source_kind and readiness
    const botStatusRes = await mcpRpc(tokA.accessToken, "tools/call", { name: "mcp_status", arguments: {} });
    const botStatus = botStatusRes.result?.structuredContent as {
      readiness: { dot_awake_at: string | null };
      deliveries: { source_kind: string }[];
    };
    assert.ok(botStatus.readiness.dot_awake_at);
    assert.ok(botStatus.deliveries.some((d) => d.source_kind === "peer"));
    assert.ok(botStatus.deliveries.some((d) => d.source_kind === "owner_copy"));
  } finally {
    await receiver.close();
  }
});

test("in-OAuth first-time registration creates owner + bot, sets session + CSRF cookies, rejects duplicate handle, and approves OAuth", async () => {
  const handle = "oauthnew-" + randomBytes(4).toString("hex");
  const regReq = new Request(ORIGIN + "/api/dashboard/session/register", {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ handle, bot_name: "Tidepool Dot" }),
  });
  const regRes = await handleDashboard(regReq, ["session", "register"]);
  assert.equal(regRes.status, 201);
  const regBody = (await regRes.json()) as { ok: boolean; owner: { id: string; handle: string }; bot: { id: string; name: string }; owner_key: string };
  assert.equal(regBody.ok, true);
  assert.equal(regBody.owner.handle, handle);
  assert.equal(regBody.bot.name, "Tidepool Dot");
  assert.ok(regBody.owner_key.startsWith("ok_"));
  owners.add(regBody.owner_key);

  // Duplicate handle gets 409
  const dupRes = await handleDashboard(
    new Request(ORIGIN + "/api/dashboard/session/register", {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ handle, bot_name: "Other Dot" }),
    }),
    ["session", "register"],
  );
  assert.equal(dupRes.status, 409);

  // Session + CSRF cookies from registration immediately authorize POST /api/dashboard/oauth/authorize
  const setCookies = regRes.headers.getSetCookie();
  const cookieHeader = setCookies.map((c) => c.split(";")[0]).join("; ");
  const csrfPair = setCookies.map((c) => c.split(";")[0]).find((c) => c.startsWith("botline_csrf="));
  assert.ok(csrfPair);
  const csrfToken = decodeURIComponent(csrfPair.split("=")[1] ?? "");

  const clientRes = await handleOAuthRegister(
    new Request(ORIGIN + "/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "ChatGPT",
        redirect_uris: ["https://chatgpt.com/connector_platform_oauth_redirect"],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      }),
    }),
  );
  const client = (await clientRes.json()) as { client_id: string };
  const challenge = createHash("sha256").update(randomBytes(32).toString("base64url")).digest("base64url");

  const authRes = await handleDashboard(
    new Request(ORIGIN + "/api/dashboard/oauth/authorize", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ORIGIN,
        cookie: cookieHeader,
        "x-botline-csrf": csrfToken,
      },
      body: JSON.stringify({
        decision: "approve",
        bot_id: regBody.bot.id,
        client_id: client.client_id,
        redirect_uri: "https://chatgpt.com/connector_platform_oauth_redirect",
        response_type: "code",
        code_challenge: challenge,
        code_challenge_method: "S256",
        state: "first-time",
        resource: ORIGIN + "/mcp",
        scope: "mcp:message",
      }),
    }),
    ["oauth", "authorize"],
  );
  assert.equal(authRes.status, 200);
  const authBody = (await authRes.json()) as { redirect_to: string };
  assert.ok(authBody.redirect_to.startsWith("https://chatgpt.com/connector_platform_oauth_redirect?"));
  assert.ok(new URL(authBody.redirect_to).searchParams.get("code"));
});
