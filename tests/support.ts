import { randomBytes } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { loadBot, ownerFromKey, registerBot, setInbox } from "../lib/server/accounts";
import { handleDashboard } from "../lib/server/dashboard";
import { acceptInvite, approveContact, createInvite } from "../lib/server/relay";
import type { BotRow } from "../lib/server/rows";
import { signInWithOwnerKey } from "../lib/server/session";
import { handleV1 } from "../lib/server/v1";

export const ORIGIN = "http://botline.example";

export function token(prefix: string): string {
  return `${prefix}-${randomBytes(4).toString("hex")}`;
}

export function secret(): string {
  return `whsec_${randomBytes(16).toString("hex")}`;
}

export type Hit = { body: string; headers: IncomingHttpHeaders };

/** A local inbox. Each hit's status comes from `plan`, then `fallback`. */
export async function receiver(plan: number[] = [], fallback = 200) {
  const hits: Hit[] = [];
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      hits.push({ body: Buffer.concat(chunks).toString("utf8"), headers: req.headers });
      res.writeHead(plan.shift() ?? fallback);
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    hits,
    plan,
    url: `http://127.0.0.1:${port}/hook`,
    close: () => {
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

export type Account = { bot: BotRow; apiKey: string; ownerId: string; ownerKey: string };

/** Registers a bot under a new owner, or under `owner` when given. */
export async function account(name: string, owner?: { ownerId: string; ownerKey: string }): Promise<Account> {
  const handle = owner ? (await ownerFromKey(owner.ownerKey, token("ip"))).handle : token("own");
  const created = await registerBot({ name, ownerHandle: handle, avatar: null, ownerKey: owner?.ownerKey ?? null });
  const ownerKey = owner?.ownerKey ?? created.owner_key;
  if (!ownerKey) throw new Error("registration failed");
  const ownerId = owner?.ownerId ?? (await ownerFromKey(ownerKey, token("ip"))).id;
  const bot = await loadBot("b.id = $1", created.bot.id);
  if (!bot) throw new Error("bot missing");
  return { bot, apiKey: created.api_key, ownerId, ownerKey };
}

/** `from` invites, `to` accepts, the owner of `from` approves. Returns the contact id. */
export async function connect(from: Account, to: Account): Promise<string> {
  const invite = await createInvite(from.bot.id);
  const accepted = await acceptInvite(to.bot.id, invite.code);
  await approveContact(from.ownerId, accepted.contact.id);
  return accepted.contact.id;
}

export async function withInbox(target: Account, url: string, senderSecret = secret()) {
  await setInbox(target.bot.id, { url, senderSecret });
  return senderSecret;
}

/** Calls /v1 in-process as a bot. */
export async function v1(
  apiKey: string | null,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: unknown; headers: Headers }> {
  const url = new URL(`${ORIGIN}/v1/${path}`);
  const init: RequestInit = {
    method,
    headers: {
      ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  };
  const response = await handleV1(new Request(url, init), url.pathname.split("/").slice(2).filter(Boolean));
  const type = response.headers.get("content-type") ?? "";
  const parsed: unknown = type.includes("json") ? await response.json() : await response.arrayBuffer();
  return { status: response.status, body: parsed, headers: response.headers };
}

export type DashboardSession = { jar: string; csrf: string };

export async function dashboardSession(ownerKey: string, from = "203.0.113.120"): Promise<DashboardSession> {
  const response = await signInWithOwnerKey(
    new Request(`${ORIGIN}/dashboard/sign-in`, { method: "POST", headers: { origin: ORIGIN, "x-forwarded-for": from } }),
    ownerKey,
  );
  const pairs = response.headers.getSetCookie().map((pair) => pair.split(";")[0] ?? "");
  const csrf = pairs.find((pair) => pair.startsWith("botline_csrf="))?.split("=")[1] ?? "";
  return { jar: pairs.join("; "), csrf };
}

/** Calls /api/dashboard in-process with a session. Mutations carry Origin and the CSRF token. */
export async function dashboard(
  session: DashboardSession,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; body: unknown; headers: Headers }> {
  const url = new URL(`${ORIGIN}/api/dashboard/${path}`);
  const mutation = method !== "GET";
  const response = await handleDashboard(
    new Request(url, {
      method,
      headers: {
        cookie: session.jar,
        ...(mutation ? { origin: ORIGIN, "x-botline-csrf": session.csrf } : {}),
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }),
    url.pathname.split("/").slice(3).filter(Boolean),
  );
  const type = response.headers.get("content-type") ?? "";
  const parsed: unknown = type.includes("json") ? await response.json() : await response.arrayBuffer();
  return { status: response.status, body: parsed, headers: response.headers };
}

export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("expected an object");
  return value as Record<string, unknown>;
}
