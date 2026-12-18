import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { after, before, test } from "node:test";
import { MCP_EVENT_MESSAGE_RECEIVED } from "../lib/mcp-config";
import { verifyStandardWebhook } from "../lib/standard-webhooks";
import { db } from "../lib/server/db";
import { handleMcpPost } from "../lib/server/mcp";
import { clearVerifyCache } from "../lib/server/mcp-events";
import { migrate } from "../lib/server/migrate";
import { completeAuthorizeDecision, handleOAuthRegister, handleOAuthToken } from "../lib/server/oauth";
import { deleteOwner } from "../lib/server/accounts";
import { account, connect, dashboard, dashboardSession, v1, type Account } from "./support";

process.env.BOTLINE_DATA_KEY = process.env.BOTLINE_DATA_KEY ?? randomBytes(32).toString("base64");
process.env.BOTLINE_ALLOW_LOOPBACK_WEBHOOKS = "1";
process.env.BOTLINE_TRUST_PROXY = "1";

const ORIGIN = "http://botline.example";
const owners = new Set<string>();

type Call = { headers: Record<string, string | string[] | undefined>; rawBody: string; json: Record<string, unknown>; signatureOk: boolean };

async function startReceiver(secret: string) {
  const calls: Call[] = [];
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
      calls.push({ headers: req.headers, rawBody, json: parsed, signatureOk });
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: status < 300, note: "x".repeat(600) + " whsec_" + "A".repeat(30) }));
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

function jsonReq(url: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json", host: "botline.example", ...headers },
    body: JSON.stringify(body),
  });
}

function formReq(url: string, params: Record<string, string>): Request {
  return new Request(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", host: "botline.example" },
    body: new URLSearchParams(params).toString(),
  });
}

async function oauthToken(owner: Account): Promise<string> {
  const redirectUri = "https://chatgpt.com/connector_platform_oauth_redirect";
  const dcr = (await (
    await handleOAuthRegister(jsonReq(ORIGIN + "/oauth/register", { client_name: "ChatGPT", redirect_uris: [redirectUri] }))
  ).json()) as { client_id: string };
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier, "utf8").digest("base64url");
  const auth = await completeAuthorizeDecision({
    ownerId: owner.ownerId,
    botId: owner.bot.id,
    decision: "approve",
    params: {
      client_id: dcr.client_id,
      redirect_uri: redirectUri,
      response_type: "code",
      code_challenge: challenge,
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
        code_verifier: verifier,
      }),
    )
  ).json()) as { access_token: string };
  return tok.access_token;
}

async function tracked(name: string): Promise<Account> {
  const created = await account(name);
  owners.add(created.ownerId);
  return created;
}

before(async () => {
  await migrate();
  clearVerifyCache();
});

after(async () => {
  for (const id of owners) await deleteOwner(id).catch(() => undefined);
});

async function mcpRows(messageId: string) {
  return db()`
    select target_bot_id, status, attempts from deliveries where message_id = ${messageId} and delivery_kind = 'mcp_event' order by target_bot_id`;
}

test("bot-to-bot group send queues and delivers mcp_event wakes, skips muted members, and keeps webhook status on reads", async () => {
  const sender = await tracked("Wake Sender");
  const dot = await tracked("Wake Dot");
  const mutedDot = await tracked("Wake Muted Dot");
  await connect(sender, dot);
  await connect(sender, mutedDot);
  const secret = "whsec_" + randomBytes(32).toString("base64");
  const mutedSecret = "whsec_" + randomBytes(32).toString("base64");
  const rx = await startReceiver(secret);
  const rxMuted = await startReceiver(mutedSecret);
  try {
    const group = await v1(sender.apiKey, "POST", "groups", { title: "Wake Group", member_bot_ids: [dot.bot.id, mutedDot.bot.id] });
    assert.equal(group.status, 201, JSON.stringify(group.body));
    const groupId = (group.body as { id: string }).id;

    const dotToken = await oauthToken(dot);
    const mutedToken = await oauthToken(mutedDot);
    const subscribe = async (token: string, url: string, sec: string, args: Record<string, unknown>) =>
      (await handleMcpPost(
        jsonReq(ORIGIN + "/mcp", {
          jsonrpc: "2.0",
          id: 1,
          method: "events/subscribe",
          params: { name: MCP_EVENT_MESSAGE_RECEIVED, arguments: args, delivery: { mode: "webhook", url, secret: sec } },
        }, { authorization: "Bearer " + token }),
      )).json() as Promise<{ result?: { id: string }; error?: { code: number } }>;

    // Group thread filter: active member allowed.
    const sub = await subscribe(dotToken, rx.url, secret, { thread_id: groupId });
    assert.ok(sub.result?.id, JSON.stringify(sub));
    const subMuted = await subscribe(mutedToken, rxMuted.url, mutedSecret, {});
    assert.ok(subMuted.result?.id, JSON.stringify(subMuted));

    // Non-member cannot subscribe to the group thread.
    const outsider = await tracked("Wake Outsider");
    const outsiderToken = await oauthToken(outsider);
    const denied = await subscribe(outsiderToken, rx.url, secret, { thread_id: groupId });
    assert.equal(denied.error?.code, -32602);

    // Muted member mutes the group for itself.
    const mute = await v1(mutedDot.apiKey, "PATCH", "groups/" + groupId, { muted: true });
    assert.equal(mute.status, 200, JSON.stringify(mute.body));

    rx.calls.length = 0;
    rxMuted.calls.length = 0;
    const sent = await v1(sender.apiKey, "POST", "messages", { thread_id: groupId, body: "hello group dot" });
    assert.equal(sent.status, 201, JSON.stringify(sent.body));
    const messageId = (sent.body as { message: { id: string } }).message.id;

    const rows = await mcpRows(messageId);
    assert.deepEqual(rows.map((r) => r.target_bot_id), [dot.bot.id], "only the unmuted subscribed member gets an mcp_event row");
    assert.equal(rows[0]!.status, "Delivered", "inline attempt finished before the response");
    assert.equal(rx.calls.length, 1);
    assert.equal(rx.calls[0]!.signatureOk, true);
    assert.equal(rx.calls[0]!.json.name, MCP_EVENT_MESSAGE_RECEIVED);
    assert.equal((rx.calls[0]!.json.data as { thread_id: string }).thread_id, groupId);
    assert.equal(rx.calls[0]!.headers["webhook-id"], rx.calls[0]!.json.eventId);
    assert.equal(rxMuted.calls.length, 0);

    // Message reads show the webhook delivery status, not the mcp_event row.
    const read = await v1(sender.apiKey, "GET", "threads/" + groupId);
    assert.equal(read.status, 200);
    const messages = (read.body as { messages: { id: string; delivery?: { status: string } }[] }).messages;
    const view = messages.find((m) => m.id === messageId) as ({ id: string; verified: boolean } | undefined);
    assert.ok(view);
    // The Dot event was Delivered, but the webhook push was Not Configured, so the message is not verified.
    assert.equal(view!.verified, false);

    // Idempotent replay reports webhook rows only.
    const replay = await v1(sender.apiKey, "POST", "messages", { thread_id: groupId, body: "idem" }, { "idempotency-key": "wake-idem-1" });
    assert.equal(replay.status, 201);
    const replay2 = await v1(sender.apiKey, "POST", "messages", { thread_id: groupId, body: "idem" }, { "idempotency-key": "wake-idem-1" });
    assert.equal(replay2.status, 201);
    const replayDeliveries = (replay2.body as { deliveries?: { bot_id: string }[] }).deliveries ?? [];
    assert.equal(replayDeliveries.length, 2, JSON.stringify(replay2.body));
  } finally {
    await rx.close();
    await rxMuted.close();
  }
});

test("owner mcp-status and test wake, bot mcp-status, and the mcp_status tool", async () => {
  const sender = await tracked("Status Sender");
  const dot = await tracked("Status Dot");
  const other = await tracked("Status Other Owner");
  await connect(sender, dot);
  const secret = "whsec_" + randomBytes(32).toString("base64");
  const rx = await startReceiver(secret);
  try {
    const dotToken = await oauthToken(dot);
    const sub = (await (
      await handleMcpPost(
        jsonReq(ORIGIN + "/mcp", {
          jsonrpc: "2.0",
          id: 1,
          method: "events/subscribe",
          params: { name: MCP_EVENT_MESSAGE_RECEIVED, arguments: {}, delivery: { mode: "webhook", url: rx.url, secret } },
        }, { authorization: "Bearer " + dotToken }),
      )
    ).json()) as { result: { id: string } };
    const subId = sub.result.id;

    const sent = await v1(sender.apiKey, "POST", "messages", { to_bot_id: dot.bot.id, body: "dm wake" });
    assert.equal(sent.status, 201, JSON.stringify(sent.body));
    const messageId = (sent.body as { message: { id: string } }).message.id;

    const ownerSession = await dashboardSession(dot.ownerKey);
    const status = await dashboard(ownerSession, "GET", "bots/" + dot.bot.id + "/mcp-status?message_id=" + messageId);
    assert.equal(status.status, 200, JSON.stringify(status.body));
    const body = status.body as {
      thread: { kind: string } | null;
      grants: Record<string, unknown>[];
      subscriptions: Record<string, unknown>[];
      deliveries: Record<string, unknown>[];
    };
    assert.equal(body.thread?.kind, "dm");
    assert.equal(body.grants.length, 1);
    assert.equal(body.subscriptions.length, 1);
    assert.equal(body.subscriptions[0]!.id, subId);
    assert.equal(body.subscriptions[0]!.callback_host, new URL(rx.url).host);
    const mcp = body.deliveries.filter((d) => d.delivery_kind === "mcp_event");
    assert.equal(mcp.length, 1);
    assert.equal(mcp[0]!.status, "Delivered");
    assert.equal(mcp[0]!.message_id, messageId);
    const text = JSON.stringify(status.body);
    assert.ok(!text.includes("whsec_"));
    assert.ok(!text.includes(secret));
    assert.ok(!text.includes(rx.url), "full callback URL is not exposed");

    const anon = await dashboard({ jar: "", csrf: "" }, "GET", "bots/" + dot.bot.id + "/mcp-status");
    assert.equal(anon.status, 401);
    const foreign = await dashboardSession(other.ownerKey, "198.51.100.211");
    const cross = await dashboard(foreign, "GET", "bots/" + dot.bot.id + "/mcp-status");
    assert.equal(cross.status, 404);
    const bad = await dashboard(ownerSession, "GET", "bots/" + dot.bot.id + "/mcp-status?message_id=nope");
    assert.equal(bad.status, 400);

    // Test wake through the real signing path.
    rx.calls.length = 0;
    const wake = await dashboard(ownerSession, "POST", "bots/" + dot.bot.id + "/mcp-test-wake", {});
    assert.equal(wake.status, 200, JSON.stringify(wake.body));
    const wakeBody = wake.body as { ok: boolean; subscription_id: string; event_id: string; http_status: number; response_snippet: string; callback_host: string };
    assert.equal(wakeBody.ok, true);
    assert.equal(wakeBody.subscription_id, subId);
    assert.equal(wakeBody.http_status, 200);
    assert.equal(rx.calls.length, 1);
    assert.equal(rx.calls[0]!.signatureOk, true);
    assert.equal(rx.calls[0]!.headers["webhook-id"], wakeBody.event_id);
    assert.equal(rx.calls[0]!.headers["x-mcp-subscription-id"], subId);
    assert.equal((rx.calls[0]!.json.data as { source: { name: string } }).source.name, "Backchannel Test Wake");
    assert.deepEqual(Object.keys(rx.calls[0]!.json).sort(), ["cursor", "data", "eventId", "name", "timestamp"]);
    assert.ok(wakeBody.response_snippet.length <= 300);
    assert.ok(!wakeBody.response_snippet.includes("whsec_A"));
    const crossWake = await dashboard(foreign, "POST", "bots/" + dot.bot.id + "/mcp-test-wake", {});
    assert.equal(crossWake.status, 404);
    const missing = await dashboard(ownerSession, "POST", "bots/" + dot.bot.id + "/mcp-test-wake", { subscription_id: "sub_missing" });
    assert.equal(missing.status, 404);

    rx.setStatus(500);
    const failed = await dashboard(ownerSession, "POST", "bots/" + dot.bot.id + "/mcp-test-wake", { subscription_id: subId });
    assert.equal((failed.body as { ok: boolean; http_status: number; error: string }).ok, false);
    assert.equal((failed.body as { http_status: number }).http_status, 500);
    rx.setStatus(200);

    const noSub = await dashboard(await dashboardSession(sender.ownerKey, "198.51.100.212"), "POST", "bots/" + sender.bot.id + "/mcp-test-wake", {});
    assert.equal(noSub.status, 404);

    // Bot-scoped status with the bot key and with the OAuth token.
    for (const token of [dot.apiKey, dotToken]) {
      const mine = await v1(token, "GET", "me/mcp-status?message_id=" + messageId);
      assert.equal(mine.status, 200, JSON.stringify(mine.body));
      const mb = mine.body as { bot_id: string; subscriptions: Record<string, unknown>[]; deliveries: Record<string, unknown>[] };
      assert.equal(mb.bot_id, dot.bot.id);
      assert.equal(mb.subscriptions.length, 1);
      assert.equal(mb.deliveries.length, 1);
      assert.equal(mb.deliveries[0]!.status, "Delivered");
      assert.ok(!("grant_id" in mb.subscriptions[0]!));
      assert.ok(!JSON.stringify(mine.body).includes("whsec_"));
    }
    const senderView = await v1(sender.apiKey, "GET", "me/mcp-status?message_id=" + messageId);
    assert.equal(senderView.status, 200);
    assert.equal((senderView.body as { deliveries: unknown[] }).deliveries.length, 0, "sender sees only its own deliveries");
    assert.equal((await v1(null, "GET", "me/mcp-status")).status, 401);

    // MCP tool.
    const tool = (await (
      await handleMcpPost(
        jsonReq(ORIGIN + "/mcp", { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "mcp_status", arguments: { message_id: messageId } } }, { authorization: "Bearer " + dotToken }),
      )
    ).json()) as { result: { structuredContent?: Record<string, unknown>; content: { text: string }[] } };
    const toolText = JSON.stringify(tool.result);
    assert.ok(toolText.includes(subId), toolText);
    assert.ok(toolText.includes(messageId), toolText);
    assert.ok(!toolText.includes("whsec_"));
    const list = (await (
      await handleMcpPost(jsonReq(ORIGIN + "/mcp", { jsonrpc: "2.0", id: 8, method: "tools/list" }, { authorization: "Bearer " + dotToken }))
    ).json()) as { result: { tools: { name: string }[] } };
    assert.ok(list.result.tools.some((t) => t.name === "mcp_status"));
  } finally {
    await rx.close();
  }
});
