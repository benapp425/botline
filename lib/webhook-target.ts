import { lookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP } from "node:net";
import { HttpError } from "./http-error";

const blocked = new BlockList();
blocked.addSubnet("0.0.0.0", 8, "ipv4");
blocked.addSubnet("10.0.0.0", 8, "ipv4");
blocked.addSubnet("100.64.0.0", 10, "ipv4");
blocked.addSubnet("127.0.0.0", 8, "ipv4");
blocked.addSubnet("169.254.0.0", 16, "ipv4");
blocked.addSubnet("172.16.0.0", 12, "ipv4");
blocked.addSubnet("192.0.0.0", 24, "ipv4");
blocked.addSubnet("192.0.2.0", 24, "ipv4");
blocked.addSubnet("192.88.99.0", 24, "ipv4");
blocked.addSubnet("192.168.0.0", 16, "ipv4");
blocked.addSubnet("198.18.0.0", 15, "ipv4");
blocked.addSubnet("198.51.100.0", 24, "ipv4");
blocked.addSubnet("203.0.113.0", 24, "ipv4");
blocked.addSubnet("224.0.0.0", 4, "ipv4");
blocked.addSubnet("240.0.0.0", 4, "ipv4");
blocked.addAddress("::", "ipv6");
blocked.addAddress("::1", "ipv6");
blocked.addSubnet("::", 96, "ipv6");
blocked.addSubnet("100::", 64, "ipv6");
blocked.addSubnet("fc00::", 7, "ipv6");
blocked.addSubnet("fe80::", 10, "ipv6");
blocked.addSubnet("fec0::", 10, "ipv6");
blocked.addSubnet("ff00::", 8, "ipv6");
blocked.addSubnet("2001::", 32, "ipv6");
blocked.addSubnet("2001:db8::", 32, "ipv6");
blocked.addSubnet("2002::", 16, "ipv6");
blocked.addSubnet("64:ff9b::", 96, "ipv6");
blocked.addSubnet("64:ff9b:1::", 48, "ipv6");

const LOCAL_HTTP = new Set(["localhost", "127.0.0.1", "::1"]);

/**
 * Plain HTTP to a loopback literal is for local tests and the e2e receiver
 * only. It is off unless BOTLINE_ALLOW_LOOPBACK_WEBHOOKS is 1, so a hosted
 * deploy cannot be pointed at a service on its own host.
 *
 * GITHUB_ACTIONS=true also allows it, so the CI e2e receiver on 127.0.0.1
 * works without a workflow change. A hosted deploy never runs with that
 * variable. Remove this once ci.yml sets BOTLINE_ALLOW_LOOPBACK_WEBHOOKS.
 */
export function loopbackWebhooksAllowed(): boolean {
  return process.env.BOTLINE_ALLOW_LOOPBACK_WEBHOOKS === "1" || process.env.GITHUB_ACTIONS === "true";
}

function bareHost(hostname: string): string {
  if (hostname.startsWith("[") && hostname.endsWith("]")) return hostname.slice(1, -1);
  return hostname;
}

/** True for loopback, private, link-local, multicast, and documentation ranges, including IPv4-mapped IPv6. */
export function addressBlocked(ip: string): boolean {
  const bare = bareHost(ip).toLowerCase();
  const family = isIP(bare);
  if (family === 4) return blocked.check(bare, "ipv4");
  if (family === 6) {
    if (blocked.check(bare, "ipv6")) return true;
    // IPv4-mapped IPv6 connects to the IPv4 address, so judge that address.
    const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(bare)?.[1];
    if (mapped) return blocked.check(mapped, "ipv4");
    if (bare.startsWith("::ffff:")) return true;
    return false;
  }
  return true;
}

function nameBlocked(hostname: string): boolean {
  const name = bareHost(hostname).toLowerCase();
  return name === "metadata.google.internal" || name.endsWith(".internal") || name.endsWith(".local");
}

export function validateWebhookUrl(raw: string): string {
  if (raw.length > 2000) throw new HttpError(400, "validation", "Webhook URL is invalid.");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new HttpError(400, "validation", "Webhook URL is invalid.");
  }
  if (url.username || url.password) {
    throw new HttpError(400, "validation", "Webhook URL can't include credentials.");
  }
  const bare = bareHost(url.hostname);
  const local = LOCAL_HTTP.has(bare);
  if (url.protocol === "http:") {
    if (!local || !loopbackWebhooksAllowed()) throw new HttpError(400, "validation", "Webhook URL must use HTTPS.");
    return url.toString();
  }
  if (url.protocol !== "https:" || local || nameBlocked(url.hostname) || (isIP(bare) !== 0 && addressBlocked(bare))) {
    throw new HttpError(400, "validation", "Webhook URL must use HTTPS.");
  }
  return url.toString();
}

export type ResolvedWebhook = {
  href: string;
  address: string;
  family: 4 | 6;
  hostname: string;
};

type LookupHit = { address: string; family: number };

export type NameLookup = (hostname: string) => Promise<readonly LookupHit[]>;

async function defaultLookup(hostname: string): Promise<readonly LookupHit[]> {
  return lookup(hostname, { all: true, verbatim: true });
}

/**
 * Resolves a webhook and refuses any address that is not public.
 * The local HTTP exception is only the literals localhost, 127.0.0.1, and ::1.
 * Delivery connects to the address returned here.
 */
export async function resolveWebhook(raw: string, resolveNames: NameLookup = defaultLookup): Promise<ResolvedWebhook> {
  const href = validateWebhookUrl(raw);
  const url = new URL(href);
  const bare = bareHost(url.hostname);
  if (url.protocol === "http:" && LOCAL_HTTP.has(bare) && loopbackWebhooksAllowed()) {
    const address = bare === "localhost" ? "127.0.0.1" : bare;
    return { href, address, family: isIP(address) === 6 ? 6 : 4, hostname: bare };
  }
  if (isIP(bare) !== 0) {
    if (addressBlocked(bare)) throw new HttpError(400, "validation", "Webhook URL must use HTTPS.");
    return { href, address: bare, family: isIP(bare) === 6 ? 6 : 4, hostname: bare };
  }
  let records: readonly LookupHit[];
  try {
    records = await resolveNames(bare);
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new Error("Webhook DNS lookup failed.");
  }
  if (records.length === 0 || records.some((record) => addressBlocked(record.address))) {
    throw new HttpError(400, "validation", "Webhook URL must use HTTPS.");
  }
  const chosen = records[0];
  if (!chosen) throw new HttpError(400, "validation", "Webhook URL must use HTTPS.");
  return { href, address: chosen.address, family: chosen.family === 6 ? 6 : 4, hostname: bare };
}

/** Connect, TLS, send, and response headers must all finish inside this window. */
export const DELIVERY_TIMEOUT_MS = 10_000;

/**
 * POSTs to the address that `resolveWebhook` checked. Redirects are not
 * followed: a 3xx is returned as its status. The response body is not read;
 * the socket is closed as soon as the status line arrives.
 */
export function postToResolved(
  resolved: ResolvedWebhook,
  body: string,
  headers: Record<string, string>,
  timeoutMs: number = DELIVERY_TIMEOUT_MS,
): Promise<number> {
  const url = new URL(resolved.href);
  const https = url.protocol === "https:";
  const payload = Buffer.from(body);
  const request = https ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      fn();
    };
    const req = request(
      {
        host: resolved.address,
        family: resolved.family,
        port: url.port || (https ? 443 : 80),
        path: `${url.pathname}${url.search}` || "/",
        method: "POST",
        servername: https ? resolved.hostname : undefined,
        agent: false,
        headers: {
          ...headers,
          host: url.host,
          "content-length": String(payload.length),
          connection: "close",
        },
        timeout: timeoutMs,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        res.destroy();
        finish(() => resolve(status));
      },
    );
    const deadline = setTimeout(() => req.destroy(new Error("timeout")), timeoutMs);
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", (error) => finish(() => reject(error)));
    req.end(payload);
  });
}

/**
 * Same SSRF-safe, DNS-pinned, no-redirect POST as `postToResolved`, but reads
 * up to `maxBodyBytes` of the response body (used for MCP Events callback verification).
 */
export function postToResolvedWithBody(
  resolved: ResolvedWebhook,
  body: string,
  headers: Record<string, string>,
  timeoutMs: number = DELIVERY_TIMEOUT_MS,
  maxBodyBytes = 16 * 1024,
): Promise<{ status: number; body: string }> {
  const url = new URL(resolved.href);
  const https = url.protocol === "https:";
  const payload = Buffer.from(body);
  const request = https ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      fn();
    };
    const req = request(
      {
        host: resolved.address,
        family: resolved.family,
        port: url.port || (https ? 443 : 80),
        path: `${url.pathname}${url.search}` || "/",
        method: "POST",
        servername: https ? resolved.hostname : undefined,
        agent: false,
        headers: {
          ...headers,
          host: url.host,
          "content-length": String(payload.length),
          connection: "close",
        },
        timeout: timeoutMs,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const chunks: Buffer[] = [];
        let total = 0;
        res.on("data", (chunk: Buffer) => {
          if (total < maxBodyBytes) {
            const slice = chunk.subarray(0, maxBodyBytes - total);
            chunks.push(slice);
            total += slice.length;
          } else {
            res.destroy();
          }
        });
        res.on("end", () => finish(() => resolve({ status, body: Buffer.concat(chunks).toString("utf8") })));
        res.on("close", () => finish(() => resolve({ status, body: Buffer.concat(chunks).toString("utf8") })));
        res.on("error", (error) => finish(() => reject(error)));
      },
    );
    const deadline = setTimeout(() => req.destroy(new Error("timeout")), timeoutMs);
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", (error) => finish(() => reject(error)));
    req.end(payload);
  });
}
