import { HttpError } from "../http-error";
import { startupErrorMessage } from "./errors";

export { redactSecrets, startupErrorMessage } from "./errors";

/**
 * A cheap database ping for /v1/health. Migrations are not taken here:
 * a cold start must not wait on a lock. The ping gives up after 3 seconds.
 */
export async function assertReady(): Promise<void> {
  const { db } = await import("./db");
  const { getDataKey } = await import("../crypto");
  const { logError } = await import("./http");
  try {
    if (process.env.NODE_ENV === "production") getDataKey();
  } catch (error) {
    logError("ready", error);
    if (error instanceof HttpError) throw error;
    throw new HttpError(500, "internal", startupErrorMessage(error));
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new HttpError(503, "internal", "Database is not ready.")), 3_000);
    timer.unref?.();
  });
  try {
    await Promise.race([
      db().begin(async (tx) => {
        await tx`select set_config('statement_timeout', '3s', true)`;
        await tx`select 1 as ok`;
      }),
      timeout,
    ]);
  } catch (error) {
    logError("ready", error);
    if (error instanceof HttpError) throw error;
    throw new HttpError(503, "internal", "Database is not ready.");
  } finally {
    if (timer) clearTimeout(timer);
  }
}
