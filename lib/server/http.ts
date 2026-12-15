import { isIP } from "node:net";
import { COPY, type ErrorBody } from "../contract";
import { HttpError } from "../http-error";
import { readPlatformUser, surface } from "../platform-auth";
import { asRecord } from "../validate";

export function json(data: unknown, status = 200, extra?: Record<string, string>): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extra },
  });
}

export function bearer(req: Request): string | null {
  const header = req.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  return match?.[1] ?? null;
}

export async function readJson(req: Request): Promise<Record<string, unknown>> {
  const text = await req.text();
  if (text.length > 4_000_000) {
    throw new HttpError(413, "payload_too_large", "Request body is too large.");
  }
  if (!text) return {};
  try {
    return asRecord(JSON.parse(text) as unknown);
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, "validation", "Request body is not JSON.");
  }
}

export function clientIp(req: Request): string {
  if (process.env.BOTLINE_TRUST_PROXY === "1") {
    const hop = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "";
    if (isIP(hop) !== 0) return hop;
  }
  return "local";
}

export async function guard(fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof HttpError) {
      const body: ErrorBody = { error: error.code, message: error.message };
      const headers = error.status === 429 ? { "retry-after": "60" } : undefined;
      return json(body, error.status, headers);
    }
    console.error(error);
    return json({ error: "internal", message: "Something went wrong." }, 500);
  }
}

export function requireUser(req: Request) {
  const user = readPlatformUser(req);
  if (!user) throw new HttpError(401, "sign_in_required", COPY.signIn);
  return user;
}

export function assertSurface(kind: "api" | "dashboard") {
  const mode = surface();
  if (mode !== "all" && mode !== kind) {
    throw new HttpError(404, "not_found", "This deployment does not serve that route.");
  }
}

export async function bytesFromImage(req: Request, field = "avatar"): Promise<Buffer | null> {
  const type = req.headers.get("content-type") ?? "";
  if (type.startsWith("image/")) {
    return Buffer.from(await req.arrayBuffer());
  }
  if (!type.includes("multipart/form-data")) return null;
  const form = await req.formData();
  const file = form.get(field);
  if (!(file instanceof File)) return null;
  return Buffer.from(await file.arrayBuffer());
}
