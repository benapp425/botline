/**
 * The in-process worker polls every second. Leave it off when
 * BOTLINE_DELIVERY_WORKER=0, and on Grok Build: that host sets CURSOR_APP_ID
 * and runs the app as a serverless function, so an interval does not survive
 * between requests. Retries then use the cron route.
 */
export function deliveryWorkerEnabled(): boolean {
  if (process.env.BOTLINE_DELIVERY_WORKER === "0") return false;
  if ((process.env.CURSOR_APP_ID?.trim() ?? "") !== "") return false;
  return true;
}

export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    if (process.env.NEXT_PHASE === "phase-production-build") return;
    try {
      const { applyHostedOrigin, logError } = await import("./lib/server/http");
      applyHostedOrigin();
      const { ensureMigrated } = await import("./lib/server/migrate");
      await ensureMigrated();
      const { bindSenderSecrets } = await import("./lib/server/accounts");
      // Rewrites sender secrets stored before they were bound to their bot id. Reads still accept the old form.
      await bindSenderSecrets().catch((error: unknown) => logError("bind sender secrets", error));
      if (deliveryWorkerEnabled()) {
        const { startDeliveryWorker } = await import("./lib/server/delivery");
        startDeliveryWorker();
      }
    } catch (error) {
      // Next awaits register() and turns a throw into the prerendered HTML 500,
      // before the route's guard() can answer. Keep the process up and let the
      // request report the same failure as JSON.
      const { startupErrorMessage } = await import("./lib/server/errors");
      console.error(`[botline] startup: ${startupErrorMessage(error)}`);
    }
  }
}
