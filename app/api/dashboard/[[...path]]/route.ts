import { internalFailure } from "../../../../lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handle(req: Request, ctx: { params: Promise<{ path?: string[] }> }) {
  try {
    const { handleDashboard } = await import("../../../../lib/server/dashboard");
    const { path } = await ctx.params;
    return await handleDashboard(req, path ?? []);
  } catch (error) {
    return internalFailure("dashboard", error);
  }
}

export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
