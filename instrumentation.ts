export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    if (process.env.NEXT_PHASE === "phase-production-build") return;
    const { migrate } = await import("./lib/server/migrate");
    await migrate();
    if (process.env.BOTLINE_DELIVERY_WORKER !== "0") {
      const { startDeliveryWorker } = await import("./lib/server/delivery");
      startDeliveryWorker();
    }
  }
}
