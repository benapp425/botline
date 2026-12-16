import { LIMITS } from "../contract";
import { secretEquals } from "../crypto";
import { HttpError } from "../http-error";
import { countAuthFailure } from "./accounts";
import { drainDeliveries, sweepExpired } from "./delivery";
import { bearer, clientIp, guard, json, logError } from "./http";

/** Shorter secrets are treated as unset. */
export const CRON_SECRET_MIN_CHARS = 32;

function cronSecret(): string | null {
  const value = process.env.BOTLINE_CRON_SECRET?.trim();
  if (!value) return null;
  if (value.length < CRON_SECRET_MIN_CHARS) {
    logError("cron", new Error(`BOTLINE_CRON_SECRET must be at least ${CRON_SECRET_MIN_CHARS} characters. The cron route is off.`));
    return null;
  }
  return value;
}

/**
 * POST (or GET, for schedulers that only send GET) /internal/cron/deliveries.
 *
 * For hosts without a long-lived process. Sends due retries and queued
 * pushes in batches, within a time budget, then deletes expired sessions,
 * rate buckets, and idempotency keys. Rows are claimed with the same leases
 * as the in-process worker, so the two can run at once without sending a
 * push twice.
 *
 * 404 when BOTLINE_CRON_SECRET is unset, so the route does not exist on a
 * host that does not use it. 401 for a missing or wrong bearer token,
 * compared in constant time.
 */
export function handleCronDeliveries(req: Request): Promise<Response> {
  return guard(async () => {
    const secret = cronSecret();
    if (!secret) throw new HttpError(404, "not_found", "Route not found.");
    const presented = bearer(req);
    if (!presented || !secretEquals(presented, secret)) {
      await countAuthFailure(clientIp(req));
      throw new HttpError(401, "unauthorized", "Send BOTLINE_CRON_SECRET as a bearer token.");
    }
    const result = await drainDeliveries({ maxAttempts: LIMITS.cronMaxAttempts, budgetMs: LIMITS.cronBudgetMs });
    await sweepExpired().catch((error: unknown) => logError("sweep", error));
    return json(result);
  });
}
