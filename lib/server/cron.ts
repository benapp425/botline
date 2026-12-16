import { LIMITS } from "../contract";
import { secretEquals } from "../crypto";
import { HttpError } from "../http-error";
import { countAuthFailure } from "./accounts";
import { drainDeliveries, sweepExpired } from "./delivery";
import { bearer, clientIp, guard, json, logError } from "./http";
import { ensureMigrated } from "./migrate";

/** Shorter secrets are treated as unset. */
export const CRON_SECRET_MIN_CHARS = 32;

/**
 * Secrets that may authorize the cron route. BOTLINE_CRON_SECRET is the
 * product name. CRON_SECRET is what a Vercel-style host scheduler sends as
 * the bearer. A value shorter than 32 characters is ignored. The route is
 * 404 only when no value qualifies.
 */
function cronSecrets(): string[] {
  const secrets: string[] = [];
  for (const name of ["BOTLINE_CRON_SECRET", "CRON_SECRET"] as const) {
    const value = process.env[name]?.trim() ?? "";
    if (!value) continue;
    if (value.length < CRON_SECRET_MIN_CHARS) {
      logError("cron", new Error(`${name} must be at least ${CRON_SECRET_MIN_CHARS} characters. That value is ignored.`));
      continue;
    }
    secrets.push(value);
  }
  return secrets;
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
 * 404 when neither BOTLINE_CRON_SECRET nor CRON_SECRET is set to at least 32
 * characters, so the route does not exist on a host that does not use it.
 * 401 for a missing or wrong bearer token, compared in constant time.
 */
export function handleCronDeliveries(req: Request): Promise<Response> {
  return guard(async () => {
    const secrets = cronSecrets();
    if (secrets.length === 0) throw new HttpError(404, "not_found", "Route not found.");
    const presented = bearer(req);
    let authorized = false;
    if (presented) {
      for (const secret of secrets) {
        if (secretEquals(presented, secret)) authorized = true;
      }
    }
    if (!authorized) {
      await ensureMigrated()
        .then(() => countAuthFailure(clientIp(req)))
        .catch((error: unknown) => logError("cron auth", error));
      throw new HttpError(401, "unauthorized", "Send BOTLINE_CRON_SECRET as a bearer token.");
    }
    await ensureMigrated();
    const result = await drainDeliveries({ maxAttempts: LIMITS.cronMaxAttempts, budgetMs: LIMITS.cronBudgetMs });
    await sweepExpired().catch((error: unknown) => logError("sweep", error));
    return json(result);
  });
}
