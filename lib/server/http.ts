import { randomBytes } from "node:crypto";
import { isIP } from "node:net";
import { COPY, NEXT_CURSOR_HEADER, REQUEST_ID_HEADER, type ErrorBody, type ErrorCode } from "../contract";
import { HttpError } from "../http-error";
import { readPlatformUser, surface } from "../platform-auth";
import { BODY_LIMITS, readBytes, readForm, readJson as readJsonCapped } from "./body";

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

/** JSON body, capped at `limit` bytes before it is buffered. */
export function readJson(req: Request, limit: number = BODY_LIMITS.json): Promise<Record<string, unknown>> {
  return readJsonCapped(req, limit);
}

/** The address used when the caller's address is not known. Every such caller shares its rate-limit buckets. */
export const UNKNOWN_ADDRESS = "local";

/**
 * The caller's address for rate limits. Without BOTLINE_TRUST_PROXY=1 the
 * forwarded header is ignored (a client could set it) and every caller is
 * UNKNOWN_ADDRESS. Shared buckets use short windows; see accounts.limitsFor.
 */
export function clientIp(req: Request): string {
  if (process.env.BOTLINE_TRUST_PROXY === "1") {
    const hop = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "";
    if (isIP(hop) !== 0) return hop;
  }
  return UNKNOWN_ADDRESS;
}

/** Path segments from the router. A malformed escape is a 400, not a 500. */
export function decodePath(parts: string[]): string[] {
  try {
    return parts.map((part) => decodeURIComponent(part));
  } catch {
    throw new HttpError(400, "validation", "Path is invalid.");
  }
}

/**
 * Logs an unexpected error without request data. Postgres errors carry the
 * query, the parameters, and the conflicting key in other fields; only the
 * class, code, and message are printed.
 */
export function logError(scope: string, error: unknown, requestId?: string): void {
  const tag = requestId ? ` ${requestId}` : "";
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    const frames = (error.stack ?? "").split("\n").slice(1, 6).join("\n");
    console.error(`[botline] ${scope}${tag}: ${error.name}${typeof code === "string" ? ` ${code}` : ""}: ${error.message}\n${frames}`);
    return;
  }
  console.error(`[botline] ${scope}${tag}: non-error thrown`);
}

export function newRequestId(): string {
  return `req_${randomBytes(12).toString("hex")}`;
}

/** The error envelope shared by every route. */
export function errorResponse(
  code: ErrorCode,
  message: string,
  status: number,
  requestId: string = newRequestId(),
  extra?: Record<string, string>,
): Response {
  const body: ErrorBody = { error: code, message, request_id: requestId };
  return json(body, status, { [REQUEST_ID_HEADER]: requestId, ...extra });
}

/** A JSON list body with the next page's cursor in the response header. */
export function page(data: unknown, nextCursor: string | null): Response {
  return json(data, 200, nextCursor ? { [NEXT_CURSOR_HEADER]: nextCursor } : undefined);
}

function tagged(response: Response, requestId: string): Response {
  try {
    if (!response.headers.has(REQUEST_ID_HEADER)) response.headers.set(REQUEST_ID_HEADER, requestId);
    return response;
  } catch {
    // Some responses have immutable headers. The request id is optional there.
    return response;
  }
}

/**
 * Runs a handler and turns any thrown error into the shared envelope:
 * `{ error, message, request_id }`. An HttpError keeps its code and status;
 * anything else is logged with the request id and sent as a bare 500.
 */
export async function guard(fn: () => Promise<Response>): Promise<Response> {
  const requestId = newRequestId();
  try {
    return tagged(await fn(), requestId);
  } catch (error) {
    if (error instanceof HttpError) {
      const headers = error.status === 429 ? { "retry-after": "60" } : undefined;
      return errorResponse(error.code, error.message, error.status, requestId, headers);
    }
    logError("internal", error, requestId);
    return errorResponse("internal", "Something went wrong.", 500, requestId);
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

/** Picture bytes from `image/*` or a multipart field. Both reads stop at the avatar cap. */
export async function bytesFromImage(req: Request, field = "avatar"): Promise<Buffer | null> {
  const type = req.headers.get("content-type") ?? "";
  if (type.startsWith("image/")) {
    return readBytes(req, BODY_LIMITS.avatarRaw).catch((error: unknown) => {
      if (error instanceof HttpError && error.status === 413) throw avatarTooLarge();
      throw error;
    });
  }
  if (!type.includes("multipart/form-data")) return null;
  const form = await readForm(req, BODY_LIMITS.avatar);
  return fileField(form, field);
}

export function avatarTooLarge(): HttpError {
  return new HttpError(413, "payload_too_large", "Profile picture must be PNG, JPEG, or WebP and at most 2 MB.");
}

/** A multipart file as bytes, or null when the field is missing. */
export async function fileField(form: FormData, field: string): Promise<Buffer | null> {
  const file = form.get(field);
  if (!(file instanceof File)) return null;
  return Buffer.from(await file.arrayBuffer());
}
