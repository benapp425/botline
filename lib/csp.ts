/**
 * Content Security Policy for HTML pages. The React app runs with a
 * per-request nonce: middleware mints it, sends this policy on the response,
 * and passes it to Next on the request so Next stamps its own scripts with
 * it. No 'unsafe-eval' in production. Pages can't be framed; they frame
 * only blob: URLs they made themselves (a PDF preview).
 *
 * Style attributes stay allowed ('unsafe-inline' in style-src): React writes
 * inline styles, and next/font injects a style tag.
 */
export function pageCsp(nonce: string, dev = process.env.NODE_ENV !== "production"): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src 'self'${dev ? " ws: wss:" : ""}`,
    // The thread Files panel previews a PDF in a frame from a blob: URL it made from the version's bytes.
    "frame-src blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** 16 random bytes, base64. Works in the edge runtime and in Node. */
export function newNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
}

/** The header Next reads the nonce from, and the request header the root layout reads. */
export const NONCE_HEADER = "x-nonce";
