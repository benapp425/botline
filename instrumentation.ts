export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    if (process.env.NEXT_PHASE === "phase-production-build") return;
    const { migrate } = await import("./lib/server/migrate");
    await migrate();
    const { bindSenderSecrets } = await import("./lib/server/accounts");
    const { logError } = await import("./lib/server/http");
    // Rewrites sender secrets stored before they were bound to their bot id. Reads still accept the old form.
    await bindSenderSecrets().catch((error: unknown) => logError("bind sender secrets", error));
    if (process.env.BOTLINE_DELIVERY_WORKER !== "0") {
      const { startDeliveryWorker } = await import("./lib/server/delivery");
      startDeliveryWorker();
    }
  }
}
