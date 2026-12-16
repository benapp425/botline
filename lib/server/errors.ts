import { HttpError } from "../http-error";

/** Removes connection strings from text that may be logged. */
export function redactSecrets(text: string): string {
  return text
    .replace(/postgres(?:ql)?:\/\/\S+/gi, "postgres://redacted")
    .replace(/\bpassword=\S+/gi, "password=redacted");
}

/**
 * A safe sentence for a boot or health failure. Connection strings, hosts, and
 * query text stay in the log (redacted) and out of the response.
 */
export function startupErrorMessage(error: unknown): string {
  if (error instanceof HttpError) return error.message;
  const message = error instanceof Error ? error.message : "";
  const code =
    typeof error === "object" && error !== null && "code" in error ? String((error as { code?: unknown }).code ?? "") : "";
  if (message.includes("DATABASE_URL is required")) return "DATABASE_URL is required.";
  if (message.includes("BOTLINE_DATA_KEY") || message === "Stored data key is invalid.") return message.split("\n")[0].slice(0, 200);
  if (message.includes("migrations directory was not found") || message === "Migrations were not found.") {
    return "Migrations were not found.";
  }
  if (code === "ECONNREFUSED" || code === "ENOTFOUND" || code === "ETIMEDOUT" || code === "EAI_AGAIN" || code === "ENETUNREACH") {
    return `Database connection failed (${code}).`;
  }
  if (
    code === "SELF_SIGNED_CERT_IN_CHAIN" ||
    code === "DEPTH_ZERO_SELF_SIGNED_CERT" ||
    code === "UNABLE_TO_VERIFY_LEAF_SIGNATURE" ||
    code === "UNABLE_TO_GET_ISSUER_CERT_LOCALLY" ||
    code === "ERR_TLS_CERT_ALTNAME_INVALID"
  ) {
    return `Database TLS failed (${code}).`;
  }
  if (code === "28P01" || code === "28000" || code === "3D000") return `Database rejected the connection (${code}).`;
  if (code === "42P01") return "Database schema is missing. Migrations did not finish.";
  if (code === "ERR_DLOPEN_FAILED") return "A native module failed to load.";
  if (/ssl|certificate|no encryption|pg_hba/i.test(message)) {
    return "Database connection was rejected. The host may require sslmode=require.";
  }
  if (code) return `Startup failed (${code}).`;
  return "Startup failed.";
}
