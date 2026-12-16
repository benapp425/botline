export const SESSION_COOKIE = "botline_session";
export const CSRF_COOKIE = "botline_csrf";
export const SESSION_MAX_AGE_SECONDS = 12 * 60 * 60;

export function readCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}

export function hasSessionCookie(header: string | null): boolean {
  const value = readCookie(header, SESSION_COOKIE);
  return Boolean(value);
}

function cookie(name: string, value: string, maxAge: number, httpOnly: boolean): string {
  const parts = [`${name}=${value}`, "Path=/", `Max-Age=${maxAge}`, "Secure", "SameSite=Strict"];
  if (httpOnly) parts.push("HttpOnly");
  return parts.join("; ");
}

export function sessionSetCookies(sessionId: string, csrf: string): string[] {
  return [
    cookie(SESSION_COOKIE, sessionId, SESSION_MAX_AGE_SECONDS, true),
    cookie(CSRF_COOKIE, csrf, SESSION_MAX_AGE_SECONDS, false),
  ];
}

export function sessionClearCookies(): string[] {
  return [cookie(SESSION_COOKIE, "", 0, true), cookie(CSRF_COOKIE, "", 0, false)];
}
