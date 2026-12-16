import { internalFailure } from "../../../lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handle(req: Request, ctx: { params: Promise<{ path?: string[] }> }) {
  try {
    const { handleV1 } = await import("../../../lib/server/v1");
    const { path } = await ctx.params;
    return await handleV1(req, path ?? []);
  } catch (error) {
    return internalFailure("v1", error);
  }
}

export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
