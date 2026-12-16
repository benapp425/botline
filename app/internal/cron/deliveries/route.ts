import { internalFailure } from "../../../../lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** Seconds. The drain stops claiming work after 25 s; one webhook can take 10 s more. */
export const maxDuration = 60;

async function handle(req: Request) {
  try {
    const { handleCronDeliveries } = await import("../../../../lib/server/cron");
    return await handleCronDeliveries(req);
  } catch (error) {
    return internalFailure("cron", error);
  }
}

export const POST = handle;
export const GET = handle;
