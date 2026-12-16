import { handleCronDeliveries } from "../../../../lib/server/cron";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** Seconds. The drain stops claiming work after 25 s; one webhook can take 10 s more. */
export const maxDuration = 60;

export const POST = handleCronDeliveries;
export const GET = handleCronDeliveries;
