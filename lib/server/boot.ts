import { HttpError } from "../http-error";
import { startupErrorMessage } from "./errors";

export { redactSecrets, startupErrorMessage } from "./errors";

/**
 * Migrations, a live database, and, in production, the data key.
 * Failures become the JSON error envelope instead of an uncaught boot crash.
 */
export async function assertReady(): Promise<void> {
  const { ensureMigrated } = await import("./migrate");
  const { db } = await import("./db");
  const { getDataKey } = await import("../crypto");
  const { logError } = await import("./http");
  try {
    await ensureMigrated();
    await db()`select 1 as ok`;
    if (process.env.NODE_ENV === "production") getDataKey();
  } catch (error) {
    logError("ready", error);
    if (error instanceof HttpError) throw error;
    throw new HttpError(500, "internal", startupErrorMessage(error));
  }
}
